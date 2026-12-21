const endpoint = 'https://data.wprdc.org/api/3/action/datastore_search'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (x) => clean(x).toUpperCase()
const pin = (id) => typeof id === 'string' && /^\d{4}[A-Z]\d{5}[A-Z0-9]{6}$/.test(id)
const missing =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|VACANT|NOT AVAILABLE|NONE|NULL|N\/A|NO ADDRESS|UNDETERMINED|MISSING|TBA|PENDING|NOT APPLICABLE|NO SITUS|NOT ASSIGNED|NO NAME|WITHHELD|UNAVAILABLE|REDACTED|TBD|NA|NOT PROVIDED|UNDEFINED|UNDEVELOPED)\b/
function check(ok, message) {
  if (!ok) throw Error(message)
}
function date(s) {
  check(
    typeof s === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(s) &&
      s >= '1700-01-01' &&
      s !== '1899-12-30' &&
      s !== '1900-01-01' &&
      s < '2100-01-01' &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    'Invalid date',
  )
  return s
}
function query(filters, limit) {
  return { resource_id: [resource], filters: [JSON.stringify(filters)], limit: [String(limit)] }
}
function select(data, q) {
  const r = data.result,
    f = JSON.parse(q.filters[0])
  check(
    data.success === true &&
      !data.error &&
      r?.resource_id === resource &&
      Array.isArray(r.records) &&
      r.total === r.records.length &&
      r.total <= Number(q.limit[0]) &&
      Object.keys(r.filters).length === Object.keys(f).length &&
      Object.keys(f).every((k) => JSON.stringify(f[k]) === JSON.stringify(r.filters[k])),
    'Wrong resource, query or incomplete response',
  )
  return r.records
}
function address(num, street, unit, city, state, zip, municipality) {
  const words = street.split(' ')
  const pre = words.length >= 3 && /^(N|S|E|W|NE|SE|NW|SW)$/.test(words[0]) ? words.shift() : null
  const end = words.pop()
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      LANE: 'Ln',
      BOULEVARD: 'Blvd',
      COURT: 'Ct',
      TERRACE: 'Ter',
      CIRCLE: 'Cir',
      PLACE: 'Pl',
      TRAIL: 'Trl',
    }[end] ||
    'St Ave Rd Dr Ct Blvd Way Cir Hwy Pl Ln Ter Pkwy Trl Sq Aly Path Run Loop Ext Xing Pt Vw Walk Grv Byp Hts Pass Cv Trce Row Plz Pike Park'
      .split(' ')
      .find((v) => v.toUpperCase() === end)
  const name = words.join(' ')
  check(
    /^[1-9]\d*(?:[A-Z]| 1\/2)?$/.test(num) &&
      suffix &&
      /^[A-Z0-9 '\-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|SUITE|STE|BLDG|AND|BOX|ADDRESS)\b|\b(?:ST|DR|RD|AVE|LN|BLVD) \d+/.test(name) &&
      !missing.test(street),
    'Invalid or ambiguous street',
  )
  check(
    /^[A-Z][A-Z '\-]*$/.test(city) && !missing.test(city) && state === 'PA' && /^1[56]\d{3}$/.test(zip),
    'Invalid property city, state or ZIP',
  )
  check(
    !unit || (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) && !missing.test(unit) && !/^0+$/.test(unit)),
    'Invalid property unit',
  )
  const site = {
    country_code: 'US',
    state_code: state,
    county_name: 'Allegheny',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: num,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    street_suffix_type: suffix,
    unit_identifier: unit || null,
    route_number: null,
  }
  if (municipality && !missing.test(municipality))
    site.municipality_name = municipality.replace(/^\d+(?:TH|ND|ST|RD) WARD - /, '')
  return site
}

const resource = 'f4d1177a-f597-4c32-8cbf-7885f56253f6'
const permitTypes = {
  BUILDING: 'GeneralBuilding',
  'BUILDING & DEVELOPMENT APPLICATION': 'GeneralBuilding',
  ELECTRICAL: 'Electrical',
  MECHANICAL: 'MechanicalHVAC',
  'FIRE ALARM PERMIT': 'FireProtectionSystem',
  'SUPPRESSION SYSTEM PERMIT': 'FireProtectionSystem',
  'DEMOLITION PERMIT': 'Demolition',
  'LAND OPERATIONS PERMIT': 'SiteDevelopment',
}
function key(row) {
  check(
    typeof row?.permit_id === 'string' && /^[A-Z]{2,6}-\d{4}-\d{4,8}$/.test(row.permit_id),
    'Invalid permit ID',
  )
  return { permit_number: row.permit_id, issued: date(row.issue_date) }
}
const issueQuery = (k) => query({ permit_id: k.permit_number, issue_date: k.issued }, 2)
function propertyAddress(row) {
  const match =
    /^([1-9]\d*[A-Z]?(?: 1\/2)?) (.+?)(?: (?:#|APT |UNIT |STE |SUITE )([A-Z0-9-]+))?, ([A-Z '\-]+), (?:PA )?(\d{5})-?$/.exec(
      upper(row.address),
    )
  check(
    match && (!clean(row.zip_code) || match[5] === clean(row.zip_code)),
    'Missing or conflicting permit site',
  )
  return address(match[1], match[2], match[3], match[4], 'PA', match[5])
}
function permit(data, k) {
  const rows = select(data, issueQuery(k)),
    r = rows[0]
  check(
    rows.length === 1 &&
      key(r).permit_number === k.permit_number &&
      r.issue_date === k.issued &&
      pin(r.parcel_num) &&
      Object.hasOwn(permitTypes, upper(r.permit_type)),
    'Missing, ambiguous or conflicting permit',
  )
  propertyAddress(r)
  return r
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('permit'))
  const k = key(data.result?.records?.[0])
  const r = permit(data, k),
    q = issueQuery(k),
    caps = input.captures.captures,
    req = caps[0]?.request
  const actual = req?.multiValueQueryString
  check(
    caps.length === 1 &&
      caps[0].name === 'permit' &&
      req?.method === 'GET' &&
      req.url === endpoint &&
      actual &&
      Object.keys(actual).length === Object.keys(q).length &&
      Object.keys(q).every((field) => JSON.stringify(actual[field]) === JSON.stringify(q[field])) &&
      input.capture_documents.permit,
    'Conflicting permit capture',
  )
  const status = upper(r.status),
    work = upper(r.work_type)
  const improvement = {
    permit_number: k.permit_number,
    permit_issue_date: k.issued,
    improvement_type: permitTypes[upper(r.permit_type)],
    improvement_status:
      status === 'COMPLETED'
        ? 'Completed'
        : /^(CANCELED|CANCELLED|REVOKED)$/.test(status)
          ? 'Cancelled'
          : status === 'ON HOLD'
            ? 'OnHold'
            : 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  if (/^NEW (CONSTRUCTION|SYSTEM)$/.test(work)) {
    improvement.improvement_action = 'New'
    if (improvement.improvement_type === 'GeneralBuilding') {
      const category = upper(r.commercial_or_residential)
      if (category === 'RESIDENTIAL' || category === 'COMMERCIAL')
        improvement.improvement_type =
          category === 'RESIDENTIAL' ? 'ResidentialConstruction' : 'CommercialConstruction'
    }
  } else if (
    /^(MINOR |MAJOR )?ALTERATION$/.test(work) ||
    /^NON-STRUCTURAL INTERIOR ALTERATIONS\b/.test(upper(r.work_description))
  )
    improvement.improvement_action = 'Alteration'
  else if (work === 'REPLACEMENT') improvement.improvement_action = 'Replacement'
  else if (work === 'REPAIR') improvement.improvement_action = 'Repair'
  else if (improvement.improvement_type === 'Demolition') improvement.improvement_action = 'Remove'
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function add(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  await add('property_improvement', improvement)
  await add('normalized_address', propertyAddress(r))
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await add('parcel', { parcel_identifier: r.parcel_num })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await add('property', {
    parcel_identifier: r.parcel_num,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await link('property_has_property_improvement', 'property', 'property_improvement')
  const original_url =
    endpoint +
    '?' +
    Object.entries(q)
      .map(([field, [value]]) => field + '=' + encodeURIComponent(value))
      .join('&')
  await add('file', { name: 'Pittsburgh PLI ' + k.permit_number + '.json', original_url })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  const company = clean(r.contractor_name)
  if (/\b(?:LLC|CORP|COMPANY|INC|CORPORATION|LTD|LLP)\.?$/i.test(company) && !missing.test(upper(company))) {
    await add('company', { name: company, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
