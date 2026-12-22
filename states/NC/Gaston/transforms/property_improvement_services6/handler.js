const endpoint =
  'https://services6.arcgis.com/qnm8JRPoNeQjgcLi/arcgis/rest/services/BuildingPermits_2026/FeatureServer/0/query'
const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
  TRACE: 'Trce',
  ALLEY: 'Aly',
  SQUARE: 'Sq',
  POINT: 'Pt',
  EXTENSION: 'Ext',
  COVE: 'Cv',
}
function address(street, city, state, zip, unit = '') {
  const line = clean(street).replace(/\./g, '')
  const secondary = /^(.+) (?:SUITE |STE |APT |UNIT |#)\s*([A-Z0-9-]+)$/.exec(line)
  if (secondary && clean(unit)) throw invalidSourceRecord;
  const parts = (secondary ? secondary[1] : line).split(' ')
  const unitId = secondary ? secondary[2] : clean(unit).replace(/^#/, '')
  const placeholder =
    /\b(?:UNK|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|VACANT)\b/
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    typeof city !== 'string' ||
    !/^[A-Z][A-Z '.-]*$/.test(clean(city)) ||
    placeholder.test(clean(city)) ||
    placeholder.test(line) ||
    !/^[A-Z0-9 '-]+$/.test(parts.join(' ')) ||
    !/[A-Z0-9]/.test(parts.join(' ')) ||
    (unitId && (!/^[A-Z0-9-]+$/.test(unitId) || placeholder.test(unitId))) ||
    /^(?:00000|99999)/.test(zip) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^\d{5}(?:-?\d{4})?$/.test(zip) ||
    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw invalidSourceRecord;
  const plus = String(zip).replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unitId || null,
    city_name: clean(city),
    state_code: state,
    postal_code: String(zip).slice(0, 5),
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}

function dateOnly(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw invalidSourceRecord;
  return value
}
function identity(row) {
  if (
    !Number.isSafeInteger(row?.FID) ||
    row.FID <= 0 ||
    typeof row.PERMIT_NUMBER !== 'string' ||
    !/^BLDR-\d{2}-\d{2}-\d{2}-\d+$/.test(row.PERMIT_NUMBER)
  )
    throw invalidSourceRecord;
  return {
    FID: String(row.FID),
    permit_number: row.PERMIT_NUMBER,
    issue_date: dateOnly(row.ISSUE_DATE),
  }
}
function filter(row) {
  return (
    'FID=' +
    row.FID +
    " AND PERMIT_NUMBER='" +
    row.permit_number +
    "' AND ISSUE_DATE=DATE '" +
    row.issue_date +
    "'"
  )
}
function readPermit(data, where) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const row = data.features[0].attributes
  if (filter(identity(row)) !== where || row.PERMIT_TYPE !== 'Building (Residential)')
    throw invalidSourceRecord;
  const full = clean(row.ADDRESS) + ', ' + clean(row.CITY) + ', NC ' + row.POSTALCODE
  if (row.STATE !== 'NC' || clean(row.WHOLE_ADDRESS_2) !== full)
    throw invalidSourceRecord;
  const site = address(row.ADDRESS, row.CITY, row.STATE, row.POSTALCODE)
  return { row, site: { ...site, county_name: 'Gaston' } }
}

// The layer identifies contractors by trade. Only business names can be linked
// as companies. No owner, contact, or personal name is used as a company.
function contractor(value) {
  const name = clean(value)
  if (!name || /^(?:NONE|N\/A|TBD|UNKNOWN|OWNER|SELF|HOMEOWNER|OWNER BUILDER)$/.test(name))
    return null
  return name
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'permit')
    throw invalidSourceRecord;
  const request = captures[0].request
  const query = request.multiValueQueryString
  if (
    request.method !== 'GET' ||
    request.url !== endpoint ||
    query?.where?.length !== 1 ||
    query.outFields?.[0] !== '*'
  )
    throw Error('Unexpected permit request')
  const { row, site } = readPermit(JSON.parse(await readCapture('permit')), query.where[0])
  const gc = contractor(row.CONTRACTOR__GC_)
  const trades = [
    row.CONTRACTOR__ELECTRICAL_,
    row.CONTRACTOR__MECHANICAL_,
    row.Contractor__Plumbing__,
  ].map(contractor)
  const status = { Complete: 'Completed', Issued: 'Permitted', Void: 'Cancelled' }
  const permit = {
    permit_number: row.PERMIT_NUMBER,
    permit_issue_date: row.ISSUE_DATE,
    improvement_type: 'ResidentialConstruction',
    improvement_action: /^New (?:Single|Multi) Family$/.test(row.WORK_CLASS) ? 'New' : null,
    improvement_status: status[row.STATUS] ?? null,
    completion_date: null,
    contractor_type: gc ? 'GeneralContractor' : trades.some(Boolean) ? 'Specialist' : null,
  }
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', site)
  await put('property_improvement', permit)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await put('file', {
    name: 'Gaston County residential permit ' + row.PERMIT_NUMBER,
    document_type: 'BuildingPermit',
    original_url:
      endpoint +
      '?where=' +
      encodeURIComponent(query.where[0]).replace(/'/g, '%27') +
      '&outFields=%2A&f=json',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  let index = 0
  for (const name of new Set([gc, ...trades])) {
    if (
      !name ||
      !/\b(?:LLC|INC|CO|LTD|CORP|COMPANY|HOMES|BUILDERS|ELECTRIC(?:AL)?|PLUMBING|HEATING|MECHANICAL|CONSTRUCTION|SERVICES)\b/.test(
        name,
      )
    )
      continue
    const key = 'company_' + ++index
    await put('company', { name, sunbiz_document_number: null }, key)
    await link('property_improvement_has_contractor', 'property_improvement', key)
  }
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
