function exactRequest(req, base, query) {
  const actual = req?.multiValueQueryString
  return req?.method === 'GET' && req.url === base &&
    Object.keys(req).sort().join() === 'method,multiValueQueryString,url' &&
    Object.keys(actual || {}).length === Object.keys(query).length &&
    Object.keys(query).every(k => JSON.stringify(actual[k]) === JSON.stringify(query[k]))
}
const clean = v => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : ''

function original(req) {
  return req.url + '?' + Object.entries(req.multiValueQueryString).map(([k, [v]]) =>
    encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')
}


// City of Providence Department of Inspections and Standards, issued records only.
const url = 'https://data.providenceri.gov/resource/ufmm-rbej.json'
const fields = 'permitnum,issueddate,pin,originaladdress1,originalcity,originalstate,originalzip,permittype,permittypemapped,statuscurrent,applieddate,completeddate'
function timestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}$/.test(value) &&
    Number.isFinite(Date.parse(value + 'Z')) && new Date(value + 'Z').toISOString() === value + 'Z'
}
function selector(row) {
  return Object.keys(row || {}).sort().join() === 'issueddate,permitnum' &&
    timestamp(row.issueddate) && typeof row.permitnum === 'string' &&
    /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(row.permitnum) && row.permitnum.length <= 64
}
function query(row) {
  return {$select: [fields], permitnum: [row.permitnum], issueddate: [row.issueddate], $limit: ['2']}
}
function matches(rows, row) {
  return Array.isArray(rows) && rows.length === 1 && rows[0]?.permitnum === row.permitnum &&
    rows[0].issueddate === row.issueddate && Object.keys(rows[0]).every(k => fields.split(',').includes(k))
}

const suffixes = {ST: 'St', AVE: 'Ave', RD: 'Rd', LN: 'Ln', PL: 'Pl', DR: 'Dr', CT: 'Ct',
  BLVD: 'Blvd', TER: 'Ter', WAY: 'Way', CIR: 'Cir', SQ: 'Sq', PKWY: 'Pkwy', HWY: 'Hwy'}
function situs(line, city, zip) {
  const m = /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) ([A-Z]+)$/.exec(clean(line))
  const z = /^(029\d\d)(?:-(\d{4}))?$/.exec(clean(zip))
  if (!m || !z || clean(city) !== 'PROVIDENCE' || !Object.hasOwn(suffixes, m[4]) ||
      !/[A-Z]/.test(m[3]) || /\b(UNIT|APT|SUITE|STE|BLDG|PO BOX|VACANT|UNKNOWN|NONE|UNNAMED|NULL|TBD|LOT|UNASSIGNED|N|S|E|W|NE|NW|SE|SW)\b/.test(m[3]))
    return null
  return {
    country_code: 'US', state_code: 'RI', county_name: 'Providence', city_name: clean(city),
    postal_code: z[1], plus_four_postal_code: z[2] || null, route_number: null,
    street_number: m[1], street_name: m[3], street_suffix_type: suffixes[m[4]],
    street_pre_directional_text: m[2] || null, street_post_directional_text: null, unit_identifier: null,
  }
}

export async function handler({input, readCapture, map, writeJson, writeRelationship, block, reject, skip}) {
  const caps = input?.captures?.captures
  if (!Array.isArray(caps)) return block('UNSUPPORTED_ARCHIVE')
  const cap = caps[0], req = cap?.request, q = req?.multiValueQueryString
  if (caps.length !== 1 || cap?.name !== 'permit' || cap.path !== 'captures/permit.json' ||
      cap.type !== 'json' || !input.capture_documents?.permit) return reject('EXPECTED_EMBEDDED_PERMIT')
  const row = {permitnum: q?.permitnum?.[0], issueddate: q?.issueddate?.[0]}
  if (!selector(row) || !exactRequest(req, url, query(row)) ||
      (input.captures.sourceUrl != null && input.captures.sourceUrl !== original(req)) ||
      (input.captures.request_identifier != null && input.captures.request_identifier !== row.permitnum))
    return reject('INVALID_PERMIT_REQUEST')
  let rows
  try { rows = JSON.parse(await readCapture('permit')) } catch { return reject('INVALID_PERMIT_JSON') }
  if (!matches(rows, row)) return reject('PERMIT_ID_OR_DATE_CONFLICT')
  const r = rows[0]
  if (typeof r.pin !== 'string' || !/^\d{3}-\d{4}-0000$/.test(r.pin) || r.pin === '000-0000-0000' ||
      (input.parcel?.parcel_identifier != null && input.parcel.parcel_identifier !== r.pin))
    return reject('UNVERIFIED_PLAT_LOT_UNIT')
  const parts = clean(r.originaladdress1).split(/,\s*/)
  if (parts.length !== 3 || parts[1] !== clean(r.originalcity) || clean(r.originalstate) !== 'RI' ||
      parts[2] !== 'RI ' + clean(r.originalzip)) return reject('UNRESOLVED_OR_CONFLICTING_SITUS')
  const address = situs(parts[0], r.originalcity, r.originalzip)
  if (!address) return reject('INVALID_SITUS')
  const kinds = {'Building Permit': 'GeneralBuilding', 'Mechanical Permit': 'MechanicalHVAC',
    'Electrical Permit': 'Electrical', 'Plumbing Permit': 'Plumbing', 'Solar Permit': 'Solar',
    'Fire Alarm Permit': 'FireProtectionSystem', 'Residential Smoke Alarm and CO Alarm Permit': 'FireProtectionSystem',
    'Demolition Permit': 'Demolition', 'Roofing Permit': 'Roofing'}
  if (!Object.hasOwn(kinds, r.permittype)) return skip('UNSUPPORTED_PERMIT_TYPE')
  if (['Building Permit', 'Electrical Permit', 'Mechanical Permit', 'Plumbing Permit'].includes(r.permittype) &&
      r.permittype !== r.permittypemapped) return reject('PERMIT_TYPE_CONFLICT')
  if ([r.applieddate, r.completeddate].some(v => v != null && !timestamp(v)) ||
      (r.applieddate && r.applieddate > r.issueddate) ||
      (r.completeddate && (r.completeddate < r.issueddate || r.statuscurrent !== 'Complete')))
    return reject('PERMIT_CHRONOLOGY_CONFLICT')
  const status = {Complete: 'Completed', Active: 'Permitted', Cancelled: 'Cancelled', 'On Hold': 'OnHold'}
  const improvement = {
    permit_number: r.permitnum, permit_issue_date: r.issueddate.slice(0, 10),
    application_received_date: r.applieddate?.slice(0, 10) || null,
    completion_date: r.completeddate?.slice(0, 10) || null, contractor_type: null,
    improvement_type: kinds[r.permittype], improvement_action: r.permittype === 'Demolition Permit' ? 'Remove' : null,
    improvement_status: Object.hasOwn(status, r.statuscurrent) ? status[r.statuscurrent] : null,
  }
  for (const [field, key] of Object.entries({permit_number: 'permitnum', permit_issue_date: 'issueddate',
    completion_date: 'completeddate', application_received_date: 'applieddate', improvement_type: 'permittype',
    improvement_status: 'statuscurrent', improvement_action: 'permittype'}))
    if (improvement[field] != null) map('permit', [0, key], {entity: 'property_improvement', field})
  map('permit', [0, 'pin'], {entity: 'parcel', field: 'parcel_identifier'})
  for (const [field, key] of Object.entries({street_name: 'originaladdress1', street_number: 'originaladdress1',
    street_suffix_type: 'originaladdress1', city_name: 'originalcity', state_code: 'originalstate', postal_code: 'originalzip'}))
    map('permit', [0, key], {entity: 'normalized_address', field})
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  for (const [key, value] of Object.entries({parcel: {parcel_identifier: r.pin},
    normalized_address: address, property_improvement: improvement})) {
    await writeJson(key, value)
    await link(key + '_has_source_http_request', key, 'source_http_request')
  }
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
}
