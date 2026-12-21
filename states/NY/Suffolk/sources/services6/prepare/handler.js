// Suffolk County (NY) assessment identifiers and property location fields.
function check(ok, message) {
  if (!ok) throw Error(message)
}
function printParts(value) {
  check(
    typeof value === 'string' && /^\d+(?:\.\d*)?-\d+(?:\.\d*)?-\d+(?:\.\d+)?$/.test(value),
    'Expected section-block-lot print key',
  )
  const [, block, lot] = value.split('-')
  return { block: block.replace(/\.$/, ''), lot }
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
    /\b(?:UNKNOWN|UNK|UNAVAILABLE|TBD|UNDETERMINED|UNASSIGNED|NOT PROVIDED|NO SITUS|UNNAMED|VACANT|NONE|NULL|TBA|NA|NO (?:ADDRESS|STREET|NAME)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|PO BOX)\b/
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
  check(!postal || /^11[789]\d{2}(-\d{4})?$/.test(postal), 'Invalid property ZIP')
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
    county_name: 'Suffolk',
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
      total > 0,
    'Invalid assessment',
  )
  const tax = {
    tax_year: year,
    property_land_amount: land,
    property_assessed_value_amount: total,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  // A zero market field on a positive roll does not establish a market estimate.
  if (market > 0) tax.property_market_value_amount = market
  return tax
}
// NYS ITS Geospatial Services, Suffolk parcel attributes from NYS ORPTS.
const url =
  'https://services6.arcgis.com/EbVsqZ18sv1kVJ3k/arcgis/rest/services/NYS_Tax_Parcels_Public/FeatureServer/1/query'
function query(id) {
  check(typeof id === 'string' && /^47\d{24}$/.test(id), 'Expected Suffolk SWIS_SBL_ID')
  return {
    f: ['json'],
    where: ["COUNTY_NAME='Suffolk' AND SWIS_SBL_ID='" + id + "'"],
    outFields: ['*'],
    outSR: ['4326'],
    resultRecordCount: ['2'],
  }
}
function coordinate(x, y) {
  check(
    Number.isFinite(x) && Number.isFinite(y) && x > -73.6 && x < -71.7 && y > 40.5 && y < 41.4,
    'Invalid Suffolk coordinates',
  )
  return { longitude: x, latitude: y }
}
function read(data, id) {
  check(
    !data.error &&
      !data.exceededTransferLimit &&
      Array.isArray(data.features) &&
      data.features.length === 1 &&
      data.spatialReference?.wkid === 4326 &&
      data.geometryType === 'esriGeometryPolygon',
    'Missing or ambiguous parcel feature',
  )
  const { attributes: a, geometry } = data.features[0]
  check(
    a.COUNTY_NAME === 'Suffolk' &&
      a.SWIS === id.slice(0, 6) &&
      a.SBL === id.slice(6) &&
      a.SWIS_SBL_ID === id &&
      a.SWIS_PRINT_KEY_ID === a.SWIS + a.PRINT_KEY &&
      /^47\d{4}$/.test(a.CITYTOWN_SWIS) &&
      a.CITYTOWN_SWIS.slice(0, 4) === a.SWIS.slice(0, 4),
    'Conflicting parcel identifiers',
  )
  const parts = printParts(a.PRINT_KEY)
  check(Object.hasOwn(a, 'LOC_UNIT') && Object.hasOwn(a, 'LOC_ZIP'), 'Incomplete location evidence')
  const site = address(a.LOC_ST_NBR, a.LOC_STREET, a.MUNI_NAME, a.LOC_UNIT, a.LOC_ZIP)
  const printed = clean(a.PARCEL_ADDR),
    base = clean(a.LOC_ST_NBR) + ' ' + clean(a.LOC_STREET)
  check(
    printed === base || (site.unit_identifier && printed === base + ' ' + clean(a.LOC_UNIT)),
    'Conflicting printed situs or unit',
  )
  check(geometry?.rings?.length === 1, 'Expected one parcel ring')
  const ring = geometry.rings[0]
  check(
    ring.length >= 4 &&
      JSON.stringify(ring[0]) === JSON.stringify(ring.at(-1)) &&
      new Set(ring.map((p) => JSON.stringify(p))).size >= 3,
    'Invalid parcel ring',
  )
  const shape = { polygon: ring.map(([x, y]) => coordinate(x, y)) }

  const tax = assessment(a.ROLL_YR, a.LAND_AV, a.TOTAL_AV, a.FULL_MARKET_VAL)
  return {
    site,
    parts,
    a,
    shape,
    rows: [
      {
        tax,
        town: a.CITYTOWN_NAME,
        code: a.CITYTOWN_SWIS,
        school: a.SCHOOL_NAME,
        district: a.SCHOOL_CODE,
        book: a.BOOK,
        page: a.PAGE,
      },
    ],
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
