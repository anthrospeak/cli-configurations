// NYS ORPTS uses SWIS followed by the print key as the parcel identifier.
function check(ok, message) {
  if (!ok) throw Error(message)
}
function key(id) {
  check(
    typeof id === 'string' &&
      /^28\d{4}\d{1,2}(?:\.\d*)?-[A-Z0-9]+(?:\.\d*)?-[A-Z0-9]+(?:\.\d+)?$/.test(id),
    'Expected a Nassau SWIS and print key',
  )
  return { swis: id.slice(0, 6), print: id.slice(6) }
}
const clean = (value) => {
  check(value == null || typeof value === 'string', 'Invalid address field type')
  return (value || '').trim().replace(/\s+/g, ' ').toUpperCase()
}
function address(number, street, municipality, unit, zip) {
  const n = clean(number),
    town = clean(municipality)
  const words = clean(street).split(' ')
  const aliases = {
    LA: 'Ln',
    AV: 'Ave',
    AVENUE: 'Ave',
    STREET: 'St',
    ROAD: 'Rd',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    COURT: 'Ct',
    PLACE: 'Pl',
    PARKWAY: 'Pkwy',
    TERRACE: 'Ter',
  }
  const dir = (s) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = words.length > 2 && dir(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    aliases[last] ||
    'St Ave Rd Ln Ct Dr Blvd Pl Pkwy Ter Way Cir Trl Path Plz Sq Hwy Walk Tpke Cv Cres'
      .split(' ')
      .find((v) => v.toUpperCase() === last)
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  const name = words.join(' ')
  const missing =
    /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|VACANT|NONE|NULL|TBD|TBA|NA|NO (?:ADDRESS|STREET|NAME)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|PO BOX)\b/
  check(
    /^[1-9]\d*[A-Z]?$/.test(n) &&
      suffix &&
      /^[A-Z0-9 '-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !missing.test(name) &&
      !words.some(dir) &&
      !/\b(?:APT|STE|UNIT|SUITE|BLDG|FLR|FLOOR)\b/.test(name) &&
      /^[A-Z][A-Z '-]*$/.test(town) &&
      !missing.test(town),
    'Missing or ambiguous physical address',
  )
  const apt = clean(unit).replace(/^(?:APT |STE |UNIT |SUITE |# ?)/, '')
  check(
    !clean(unit) || (/^[A-Z0-9][A-Z0-9-]*$/.test(apt) && !/^0+$/.test(apt) && !missing.test(apt)),
    'Invalid property unit',
  )
  const postal = clean(zip)
  check(!postal || /^11\d{3}(-\d{4})?$/.test(postal), 'Invalid property ZIP')
  return {
    street_number: n,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: apt || null,
    route_number: null,
    municipality_name: town,
    city_name: null,
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.slice(6) || null,
    county_name: 'Nassau',
    state_code: 'NY',
    country_code: 'US',
  }
}
function assessment(year, land, total, market) {
  check(
    Number.isInteger(year) &&
      year >= 1900 &&
      year <= new Date().getUTCFullYear() + 1 &&
      [land, total, market].every((v) => Number.isSafeInteger(v) && v >= 0) &&
      land <= total &&
      total > 0 &&
      market > 0,
    'Invalid assessment',
  )
  return {
    tax_year: year,
    property_land_amount: land,
    property_assessed_value_amount: total,
    property_market_value_amount: market,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}
// NYS ITS Geospatial Services. Each point carries its own assessment roll year.
const url =
  'https://nysgeohub.ny.gov/arcgis/rest/services/Parcels/NYS_Tax_Parcel_Centroid_Points/FeatureServer/0/query'
// Ask the publisher for only the fields used as evidence. Do not capture owner
// identities, mail addresses, exemption applications or unrelated columns.
const fields = [
  'ACRES',
  'CALC_ACRES',
  'CITYTOWN_NAME',
  'CITYTOWN_SWIS',
  'COUNTY_NAME',
  'DEPTH',
  'DUP_GEO',
  'FRONT',
  'FULL_MARKET_VAL',
  'LAND_AV',
  'LOC_STREET',
  'LOC_ST_NBR',
  'LOC_UNIT',
  'LOC_ZIP',
  'MUNI_NAME',
  'PARCEL_ADDR',
  'PRINT_KEY',
  'PROP_CLASS',
  'ROLL_YR',
  'SBL',
  'SCHOOL_CODE',
  'SCHOOL_NAME',
  'SQFT_LIVING',
  'SQ_FT',
  'SWIS',
  'SWIS_PRINT_KEY_ID',
  'SWIS_SBL_ID',
  'TOTAL_AV',
  'YR_BLT',
  'OBJECTID',
]
function query(id) {
  key(id)
  return {
    f: ['json'],
    where: ["COUNTY_NAME='Nassau' AND SWIS_PRINT_KEY_ID='" + id + "'"],
    outFields: [fields.join(',')],
    outSR: ['4326'],
    resultRecordCount: ['2'],
  }
}
function read(data, id) {
  const { swis, print } = key(id)
  check(
    !data.error &&
      !data.exceededTransferLimit &&
      data.features?.length === 1 &&
      data.geometryType === 'esriGeometryPoint' &&
      data.spatialReference?.wkid === 4326,
    'Missing, ambiguous or incomplete centroid result',
  )
  const { attributes: a, geometry } = data.features[0]
  check(a && Object.keys(a).every(k => fields.includes(k)), 'Unexpected assessment column')
  check(
    a.COUNTY_NAME === 'Nassau' &&
      a.SWIS === swis &&
      a.PRINT_KEY === print &&
      a.SWIS_PRINT_KEY_ID === id &&
      a.SBL &&
      a.SWIS_SBL_ID === swis + a.SBL &&
      a.CITYTOWN_SWIS?.slice(0, 4) === swis.slice(0, 4) &&
      !a.DUP_GEO,
    'Conflicting parcel identity',
  )
  check(
    a.PROP_CLASS === '210' && Object.hasOwn(a, 'LOC_UNIT') && Object.hasOwn(a, 'LOC_ZIP'),
    'Expected one-family parcel and physical location fields',
  )
  const site = address(a.LOC_ST_NBR, a.LOC_STREET, a.MUNI_NAME, a.LOC_UNIT, a.LOC_ZIP)
  const line = clean(a.LOC_ST_NBR) + ' ' + clean(a.LOC_STREET)
  const printed = clean(a.PARCEL_ADDR)
  check(
    printed === line || (site.unit_identifier && printed === line + ' ' + clean(a.LOC_UNIT)),
    'Conflicting parcel address or unit',
  )
  check(
    Number.isFinite(geometry?.x) &&
      Number.isFinite(geometry.y) &&
      geometry.x > -73.8 &&
      geometry.x < -73.4 &&
      geometry.y > 40.5 &&
      geometry.y < 41,
    'Invalid Nassau centroid',
  )
  const tax = assessment(a.ROLL_YR, a.LAND_AV, a.TOTAL_AV, a.FULL_MARKET_VAL)
  return {
    site,
    rows: [
      {
        tax,
        town: a.CITYTOWN_NAME,
        code: a.CITYTOWN_SWIS,
        school: a.SCHOOL_NAME,
        district: a.SCHOOL_CODE,
      },
    ],
    a,
    geometry,
  }
}
async function acquireParcel({ input, params, tools }) {
  check(
    input &&
      Object.keys(input).length === 1 &&
      Object.hasOwn(input, 'parcel_id') &&
      !Object.keys(params || {}).length,
    'Only parcel_id is supported',
  )
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  check(response.status === 200, 'Assessment HTTP ' + response.status)
  read(response.json(), input.parcel_id)
  await tools.capture.save('assessment', response)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
