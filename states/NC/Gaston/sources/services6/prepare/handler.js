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
  if (secondary && clean(unit)) throw Error('Ambiguous secondary address')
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
    throw Error('Ambiguous or incomplete address')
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
    throw Error('Invalid issue date')
  return value
}
function identity(row) {
  if (
    !Number.isSafeInteger(row?.FID) ||
    row.FID <= 0 ||
    typeof row.PERMIT_NUMBER !== 'string' ||
    !/^BLDR-\d{2}-\d{2}-\d{2}-\d+$/.test(row.PERMIT_NUMBER)
  )
    throw Error('Invalid residential permit identifiers')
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
    throw Error('Expected one residential permit')
  const row = data.features[0].attributes
  if (filter(identity(row)) !== where || row.PERMIT_TYPE !== 'Building (Residential)')
    throw Error('Permit identifier, date or type conflict')
  const full = clean(row.ADDRESS) + ', ' + clean(row.CITY) + ', NC ' + row.POSTALCODE
  if (row.STATE !== 'NC' || clean(row.WHOLE_ADDRESS_2) !== full)
    throw Error('Conflicting permit address')
  const site = address(row.ADDRESS, row.CITY, row.STATE, row.POSTALCODE)
  return { row, site: { ...site, county_name: 'Gaston' } }
}

async function query(tools, where, fields, options = {}) {
  const response = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: { where: [where], outFields: [fields], f: ['json'], ...options },
  })
  if (response.status !== 200) throw Error('Permit query HTTP ' + response.status)
  const data = response.json()
  if (data.error || !Array.isArray(data.features)) throw Error('Invalid permit response')
  return { data, response }
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || dateOnly(from) > dateOnly(to))
    throw Error('Expected issue dates only, in ascending order')
  // ISSUE_DATE is an ArcGIS DateOnly field. No time-zone conversion is needed.
  const where = "ISSUE_DATE >= DATE '" + from + "' AND ISSUE_DATE <= DATE '" + to + "'"
  const rows = []
  do {
    const { data } = await query(tools, where, 'FID,PERMIT_NUMBER,ISSUE_DATE', {
      orderByFields: ['FID ASC'],
      resultOffset: [String(rows.length)],
      resultRecordCount: ['1000'],
      returnGeometry: ['false'],
    })
    for (const feature of data.features) {
      const row = identity(feature.attributes)
      if (
        row.issue_date < from ||
        row.issue_date > to ||
        (rows.length && Number(row.FID) <= Number(rows[rows.length - 1].FID))
      )
        throw Error('Out-of-range or repeated permit')
      rows.push(row)
    }
    if (!data.exceededTransferLimit) return rows
    if (!data.features.length) throw Error('Truncated permit list')
  } while (true)
}

export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Object.keys(input).length !== 3 ||
    typeof input.FID !== 'string' ||
    !/^[1-9][0-9]*$/.test(input.FID)
  )
    throw Error('Expected one unmodified permit list row')
  const where = filter(
    identity({
      FID: Number(input.FID),
      PERMIT_NUMBER: input.permit_number,
      ISSUE_DATE: input.issue_date,
    }),
  )
  const { data, response } = await query(tools, where, '*')
  readPermit(data, where)
  await tools.capture.save('permit', response)
}
