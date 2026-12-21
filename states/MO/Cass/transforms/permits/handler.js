// Open Data KC terms https://data.kcmo.org/terms
// This site provides applications using data that has been modified for use from its original source, www.data.kcmo.gov, the official open data website of the City of Kansas City. The City of Kansas City makes no claims as to the content, accuracy, timeliness, or completeness of any of the data provided at this site. The data provided at this site is subject to change at any time. It is understood that the data provided at this site is being used at one’s own risk.

const url = 'https://data.kcmo.org/resource/w8jz-wjgn.json'
const fields = 'permit_number,district,permit_type,work_class,permit_status,application_date,issue_date,finaled_date,main_address_line1,main_address_line2,main_parcel_number'
const trades = {
  Building: 'GeneralBuilding', Mechanical: 'MechanicalHVAC',
  'Fire Sprinkler': 'FireProtectionSystem', Electrical: 'Electrical',
  Plumbing: 'Plumbing', Demolition: 'Demolition',
}
const types = Object.keys(trades).flatMap(trade =>
  ['Residential', 'Commercial'].map(use => 'CPPU - ' + trade + ' (' + use + ')'))
const validId = id => typeof id === 'string' && /^[A-Z][A-Z0-9.-]*-\d+(?:-\d+)*$/.test(id)
function day(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?)?$/.test(s) ||
      !Number.isFinite(Date.parse(s)) || s < '1901-01-01' ||
      new Date(s.slice(0, 10)).toISOString().slice(0, 10) !== s.slice(0, 10)) return null
  return s.slice(0, 10)
}
function query(id) {
  return { permit_number: [id], district: ['Cass'], $select: [fields], $limit: ['2'] }
}
function matches(rows, id) {
  const a = rows?.[0]
  return Array.isArray(rows) && rows.length === 1 && a?.permit_number === id &&
    a.district === 'Cass' && types.includes(a.permit_type) && !!day(a.issue_date) &&
    Object.keys(a).every(k => fields.split(',').includes(k))
}

const clean = s => typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : ''
const unknown = /\b(?:NONE|UNKNOWN|NULL|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NO ADDRESS|VACANT|UNK|TEST|PENDING|N\/A|NA|UNADDRESSED|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|TBA|PLACEHOLDER)\b/
function address(line, city, zip) {
  const street = clean(line)
  const m = /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|NE|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|ST|RD|TER|PL|LN|DR|CT|CIR|WAY|TRL|PKWY|EXPY|HWY|SQ|PT|PASS|LOOP|TRFY|FWY|ROW|WALK|XING|HLS|VW|CV|PLZ|PATH|RUN|HTS|RDG)(?: (N|S|E|W|NW|NE|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#)([A-Z0-9-]+)| (BLD[G]? [A-Z0-9-]+))?$/.exec(street)
  if (!m || unknown.test(street + ' ' + city) || /^0+$/.test(m[3]) ||
      /\b(?:N|S|E|W|NW|NE|SE|SW|APT|STE|UNIT|SUITE|BLDG?|PO BOX)\b/.test(m[3]) ||
      (m[6] && /^0+$/.test(m[6])) || (zip && !/^64\d{3}(-\d{4})?$/.test(zip))) return null
  return {
    street_number: m[1], street_pre_directional_text: m[2] || null,
    street_name: m[3], street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null, unit_identifier: m[6] || m[7] || null,
    city_name: city, state_code: 'MO', county_name: 'Cass', country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) && !zip.endsWith('-0000') ? zip.slice(6) : null,
    route_number: null,
  }
}

export async function handler(ctx) {
  const { input, readCapture, writeJson, writeRelationship, block, retry, reject, skip } = ctx
  const entries = input?.captures?.captures
  if (!Array.isArray(entries)) return block('UNSUPPORTED_ARCHIVE')
  if (entries.length !== 1 || entries[0]?.name !== 'source') return reject('INVALID_CAPTURE_SET')
  if (!input.capture_documents?.source) return block('EMBED_CAPTURES_REQUIRED')
  const req = entries[0].request
  const q = req?.multiValueQueryString
  const id = input.captures.request_identifier
  if (!validId(id) || (input.captures.request_identifier != null &&
      input.captures.request_identifier !== id)) return reject('INVALID_REQUEST_ID')
  const expected = query(id)
  if (req?.method !== 'GET' || req.url !== url || !q ||
      Object.keys(req).sort().join() !== 'method,multiValueQueryString,url' ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) ||
        q[k].length !== 1 || q[k][0] !== expected[k][0])) return reject('REQUEST_MISMATCH')
  const raw = await readCapture('source')
  let data
  try { data = JSON.parse(raw) } catch { return reject('INVALID_JSON') }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return retry('TEMPORARY_SOURCE_ERROR')
  if (!matches(data, id)) return reject('INVALID_OR_AMBIGUOUS_RESPONSE')

  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  async function evidence(name) {
    await writeJson('source_http_request', req)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
    const args = Object.keys(expected).map(k =>
      encodeURIComponent(k) + '=' + encodeURIComponent(q[k][0]).replaceAll("'", '%27'))
    await emit('file', { name, original_url: url + '?' + args.join('&') })
  }

  const a = data[0]
  const city = /^(KANSAS CITY), MO (64\d{3}(?:-\d{4})?)$/.exec(clean(a.main_address_line2))
  const site = city && address(a.main_address_line1, city[1], city[2])
  if (!site) return reject('INVALID_PERMIT_SITUS')
  const pin = a.main_parcel_number
  if (pin != null && (typeof pin !== 'string' || !/^[1-9]\d*$/.test(pin)))
    return reject('INVALID_MUNICIPAL_PIN')
  const issue = day(a.issue_date), applied = day(a.application_date), final = day(a.finaled_date)
  const today = new Date().toISOString().slice(0, 10)
  if (issue > today || (a.application_date != null && (!applied || applied > issue)) ||
      (a.finaled_date != null && (!final || final < issue || final > today)))
    return reject('INVALID_PERMIT_DATES')
  const trade = a.permit_type.split(' - ')[1].split(' (')[0]
  const work = clean(a.work_class)
  const status = clean(a.permit_status)
  const action = trade === 'Demolition' ? 'Remove'
    : /\b(REPLACEMENT|REPLACE)\b/.test(work) ? 'Replacement'
    : /\bREPAIR\b/.test(work) ? 'Repair'
    : /\b(REMODEL|ALTERATION)\b/.test(work) ? 'Alteration'
    : /\bADDITION\b/.test(work) ? 'Addition'
    : /\bNEW\b/.test(work) ? 'New' : null
  const type = work === 'SWIMMING POOL' ? 'PoolSpaInstallation'
    : trade !== 'Building' ? trades[trade]
    : action === 'Addition' ? 'BuildingAddition'
    : a.permit_type.endsWith('(Residential)') ? 'ResidentialConstruction' : 'CommercialConstruction'
  const state = /^(CANCELLED|CANCELED|VOIDED)/.test(status) ? 'Cancelled'
    : status === 'CLOSED' && final ? 'Completed'
    : status === 'ISSUED' ? 'Permitted' : status === 'HOLD' ? 'OnHold' : null
  await evidence('Kansas City Missouri issued permit')
  await emit('property_improvement', {
    permit_number: id, permit_issue_date: issue, application_received_date: applied,
    permit_close_date: status === 'CLOSED' ? final : null, completion_date: null,
    contractor_type: null, improvement_type: type, improvement_status: state, improvement_action: action,
  })
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // The municipal PIN is distinct from a county-prefixed APN.
  if (pin) {
    await emit('parcel', { parcel_identifier: pin })
    await emit('property', { parcel_identifier: pin, property_type: 'LandParcel', property_legal_description_text: null })
    await link('property_has_property_improvement', 'property', 'property_improvement')
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
}
