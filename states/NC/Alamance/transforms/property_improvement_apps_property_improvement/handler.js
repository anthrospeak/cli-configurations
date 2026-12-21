const endpoint =
  'https://apps.alamance-nc.com/arcgis/rest/services/BuildingInspections/InspectionPermits/MapServer/0/query'
function dateOnly(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    s <= '1900-01-01' ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}
function nextDay(day) {
  return new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
}
function interval(from, to) {
  return (
    "Date_Issued >= DATE '" +
    dateOnly(from) +
    "' AND Date_Issued < DATE '" +
    nextDay(dateOnly(to)) +
    "'"
  )
}
const types = {
  'RESIDENTIAL PERMIT': 'ResidentialConstruction',
  'COMMERCIAL PERMIT': 'CommercialConstruction',
  'MECHANICAL PERMIT': 'MechanicalHVAC',
  'ELECTRICAL PERMIT': 'Electrical',
  'MANUFACTURED HOME PERMIT': 'MobileHomeRV',
  'PLUMBING PERMIT': 'Plumbing',
  'DEMOLITION PERMIT': 'Demolition',
  'SOLAR PERMIT': 'Solar',
  'GAS PERMIT': 'GasInstallation',
  'POOL PERMIT': 'PoolSpaInstallation',
}
function identity(a) {
  if (
    !Number.isSafeInteger(a.CP_ID) ||
    a.CP_ID <= 0 ||
    typeof a.FullPermitNumber !== 'string' ||
    !/^[A-Z0-9-]{5,32}$/.test(a.FullPermitNumber) ||
    !Number.isInteger(a.Date_Issued) ||
    a.Date_Issued % 86400000 !== 0
  )
    throw Error('Invalid issued permit')
  return {
    cp_id: String(a.CP_ID),
    permit_number: a.FullPermitNumber,
    issue_date: dateOnly(new Date(a.Date_Issued).toISOString().slice(0, 10)),
  }
}
function filter(r) {
  if (
    typeof r.cp_id !== 'string' ||
    !/^[1-9]\d{0,14}$/.test(r.cp_id) ||
    typeof r.permit_number !== 'string' ||
    !/^[A-Z0-9-]{5,32}$/.test(r.permit_number)
  )
    throw Error('Invalid permit identifiers')
  return (
    'CP_ID=' +
    r.cp_id +
    " AND FullPermitNumber='" +
    r.permit_number +
    "' AND " +
    interval(r.issue_date, r.issue_date)
  )
}
function permit(data, where) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const row = identity(a)
  const full = /^([^,]+), ([A-Z '-]+), NC (\d{5}(?:-\d{4})?)$/.exec(
    clean(a.FullAddress),
  )
  if (
    where !== filter(row) ||
    !full ||
    full[1] !== clean(a.Address) ||
    a.Department !== 'INSPECTIONS' ||
    !/^(?!0{10})\d{10}$/.test(a.GPIN) ||
    a.GPIN !== a.GPIN_1 ||
    !clean(a.PID) ||
    clean(a.PID) !== clean(a.TaxMapNo) ||
    !/^[1-9]\d{5}$/.test(clean(a.AKPAR_)) ||
    clean(a.ParcelStatus) !== 'ACTIVE' ||
    /\b(?:BLDG|BUILDING|UNIT|SUITE|APT) [A-Z0-9]+\b/.test(clean(a.Description))
  )
    throw invalidSourceRecord;
  const type =
    types[a.Type] ||
    (a.Type === 'OTHER PERMIT' && /SOLAR PANEL/.test(clean(a.Description))
      ? 'Solar'
      : null)
  if (!type) throw Error('Unsupported permit type')
  const situs = {
    ...address(full[1], full[2], 'NC', full[3]),
    county_name: 'Alamance',
  }
  return { a, row, situs, type }
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffixes =
  'Rd St Dr Hwy Ln Ct Pl Blvd Cir Ave Way Trl Ter Loop Pkwy Run Path Walk Trce Sq Aly Pt Cv Xing Ext Rdg Park'.split(
    ' ',
  )
const aliases = {
  ROAD: 'Rd',
  STREET: 'St',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  COURT: 'Ct',
  PLACE: 'Pl',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  BOULEVARD: 'Blvd',
}
function address(street, city, state = 'NC', zip = '') {
  const line = clean(street)
  const placeholder =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NONE|NULL|VACANT|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNAVAILABLE|MULTIPLE|VARIOUS)\b/
  const secondary = /^(.+) (?:APT |UNIT |STE |SUITE |#)\s*([A-Z0-9-]+)$/.exec(
    line,
  )
  const words = (secondary ? secondary[1] : line).split(' ')
  const number = words.shift()
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = direction.test(words[0]) ? words.shift() : null
  const post = direction.test(words[words.length - 1]) ? words.pop() : null
  const last = words.pop()
  const suffix = aliases[last] || suffixes.find((x) => x.toUpperCase() === last)
  const name = words.join(' ')
  const locality = clean(city)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|PO BOX|BOX)\b/.test(name) ||
    placeholder.test(line) ||
    (secondary && !/^[A-Z0-9][A-Z0-9-]*$/.test(secondary[2])) ||
    (locality &&
      (!/^[A-Z][A-Z '-]*$/.test(locality) || placeholder.test(locality))) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  const plus = zip.replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: secondary?.[2] || null,
    city_name: locality || null,
    state_code: state,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
const captureName = 'permit'
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== captureName)
    throw invalidSourceRecord;
  const request = captures[0].request
  if (request.method !== 'GET') throw Error('Unexpected method')
  const data = JSON.parse(await readCapture(captureName))
  let sequence = 0
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, body, key = type) {
    await writeJson(key, body)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', request)
  const query = request.multiValueQueryString
  if (
    request.url !== endpoint ||
    query?.where?.length !== 1 ||
    query.outFields?.[0] !== '*'
  )
    throw Error('Unexpected permit request')
  const { a, row, situs, type } = permit(data, query.where[0])
  const description = clean(a.Description)
  const status = clean(a.Status_1)
  // Closed does not establish a completion date or a successful final inspection.
  const improvement = {
    permit_number: row.permit_number,
    permit_issue_date: row.issue_date,
    improvement_type: type,
    improvement_status: /^(CANCELLED|CANCELED|VOID)$/.test(status)
      ? 'Cancelled'
      : status === 'ON HOLD'
        ? 'OnHold'
        : status === 'COMPLETED'
          ? 'Completed'
          : /^(ISSUED|ACTIVE|CLOSED)$/.test(status)
            ? 'Permitted'
            : null,
    completion_date: null,
    contractor_type: null,
  }
  if (/^(?:HVAC CHANGE OUT|REPLACE(?:MENT)?\b)/.test(description))
    improvement.improvement_action = 'Replacement'
  else if (/^NEW\b/.test(description)) improvement.improvement_action = 'New'
  else if (/^REPAIR\b/.test(description))
    improvement.improvement_action = 'Repair'
  await put('normalized_address', situs)
  await put('property_improvement', improvement)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await put('parcel', { parcel_identifier: a.GPIN })
  await link(
    'parcel_has_property_improvement',
    'parcel',
    'property_improvement',
  )
  await put('file', {
    name: 'Alamance County permit ' + row.permit_number,
    document_type: 'BuildingPermit',
    original_url: input.captures.sourceUrl.replace('*', '%2A'),
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
