const valid = (id) =>
  typeof id === 'string' && /^(?!0{10})\d{10}[AB]?$/.test(id)
function check(ok, message) {
  if (!ok) throw Error(message)
}
const norm = (x) =>
  (x ?? '').trim().toUpperCase().replaceAll('.', '').replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  CRST: 'Crst',
  CREST: 'Crst',
  CV: 'Cv',
  COVE: 'Cv',
  DR: 'Dr',
  DRIVE: 'Dr',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  LN: 'Ln',
  LANE: 'Ln',
  LOOP: 'Loop',
  PASS: 'Pass',
  PATH: 'Path',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  PL: 'Pl',
  PLACE: 'Pl',
  PT: 'Pt',
  POINT: 'Pt',
  RD: 'Rd',
  ROAD: 'Rd',
  RUN: 'Run',
  ST: 'St',
  STREET: 'St',
  TER: 'Ter',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  TRL: 'Trl',
  WAY: 'Way',
  WALK: 'Walk',
  LANDING: 'Lndg',
  LNDG: 'Lndg',
  TRCE: 'Trce',
  TRACE: 'Trce',
  SQ: 'Sq',
  SQUARE: 'Sq',
  CROSSING: 'Xing',
  XING: 'Xing',
}
const invalid =
  /\b(?:VACANT|NO SITE|NAME UNKNOWN|PARCEL|NO NAME|NOT AVAILABLE|NOT ASSIGNED|NOT SET|NO ADDRESS|UNKNOWN|UNNAMED|UNASSIGNED|NONE|NULL|TBD|TBA|PENDING|NOT APPLICABLE|NA|N A|UNK|UNDEFINED|MULTIPLE|VARIOUS|MISSING|REDACTED|TEST|UNAVAILABLE|UNADDRESSED|X+)\b/
const direction = (s) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s)
function site(raw, city = null, zip = null) {
  const line = norm(raw)
  const unit = line.match(
    /,? (?:UNIT |APT |STE |SUITE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/,
  )
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    post = direction(words.at(-1)) ? words.pop() : null
  const type = suffix[words.pop()],
    pre = words.length > 1 && direction(words[0]) ? words.shift() : null
  const name = words.join(' ')
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^9{5,}/.test(number) &&
      type &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      !invalid.test(line) &&
      !/(?:\b(?:LOT|TRACT|BOX|UNIT|APT|SUITE|STE|BLDG|BUILDING|TRLR|ADDRESS)\b| \d+ )/.test(
        name,
      ) &&
      !/^0+$/.test(unit?.[1]) &&
      !words.some((v, i) => suffix[v] && /^\d/.test(words[i + 1])),
    'Unnumbered, incomplete or ambiguous property street',
  )
  if (city !== null || zip !== null)
    check(
      /^[A-Z][A-Z '-]+$/.test(city) &&
        !invalid.test(city) &&
        /^294\d\d$/.test(zip),
      'Invalid site locality',
    )
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Charleston',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

function selector(input, params) {
  check(
    input &&
      !Array.isArray(input) &&
      Object.keys(input).join() === 'parcel_id' &&
      valid(input.parcel_id) &&
      !Object.keys(params ?? {}).length,
    'Only Charleston parcel_id is supported',
  )
  return input.parcel_id
}

// Copyright 2026, County of Charleston, South Carolina. Charleston County Addresses.
// The county requires written approval before publishing data. Keep the data date and credit.
const url =
  'https://services.arcgis.com/jR9eNCjAkxwH2nLe/arcgis/rest/services/Charleston_County_Addresses/FeatureServer/0/query'
const query = (id) => ({
  where: ["PID='" + id + "'"],
  outFields: ['*'],
  outSR: ['4326'],
  returnGeometry: ['true'],
  f: ['json'],
})
function directional(s) {
  const name = norm(s)
  return (
    {
      NORTH: 'N',
      SOUTH: 'S',
      EAST: 'E',
      WEST: 'W',
      NORTHEAST: 'NE',
      NORTHWEST: 'NW',
      SOUTHEAST: 'SE',
      SOUTHWEST: 'SW',
    }[name] ||
    name ||
    null
  )
}
function point(data, id) {
  check(
    valid(id) &&
      !data.error &&
      !data.exceededTransferLimit &&
      data.features?.length === 1 &&
      data.geometryType === 'esriGeometryPoint' &&
      data.spatialReference?.wkid === 4326,
    'Expected one Charleston address point',
  )
  const { attributes: a, geometry: g } = data.features[0]
  check(
    a.PID === id &&
      a.COUNTY === 'CHARLESTON' &&
      a.COUNTRY === 'US' &&
      a.POSTAL_STATE === 'SC' &&
      [0, 2, 4].includes(a.ACTIVE_FLAG) &&
      !norm(a.ANOMALY),
    'Wrong parcel or inactive address',
  )
  check(
    Number.isFinite(g.x) &&
      Number.isFinite(g.y) &&
      g.x > -80.6 &&
      g.x < -79.2 &&
      g.y > 32.4 &&
      g.y < 33.3,
    'Invalid address coordinates',
  )
  const address = site(
    a.WHOLE_ADDRESS,
    norm(a.POSTAL_TOWN),
    String(a.POSTAL_CODE),
  )
  check(
    ![a.ST_PREMOD, a.ST_PRETYP, a.ST_PRESEP, a.ST_POSMOD].some(norm) &&
      address.street_number === norm(a.FULL_HOUSE_NUM) &&
      address.street_number === String(a.HOUSE_NUMBER) + norm(a.HOUSE_SUFFIX) &&
      address.street_name === norm(a.ST_NAME) &&
      address.street_suffix_type === suffix[norm(a.ST_POSTYP)] &&
      address.street_pre_directional_text === directional(a.ST_PREDIR) &&
      address.street_post_directional_text === directional(a.ST_POSDIR) &&
      address.unit_identifier === (norm(a.UNIT) || null) &&
      (!norm(a.UNIT_TYPE) || address.unit_identifier),
    'Conflicting street or unit fields',
  )
  const municipality = norm(a.INC_MUNI)
  if (municipality && municipality !== 'UNINCORPORATED') {
    check(
      !invalid.test(municipality) && /^[A-Z][A-Z '-]+$/.test(municipality),
      'Invalid municipality',
    )
    address.municipality_name = municipality
  }
  return { a, g, address }
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const r = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  check(r.status === 200, 'Address service HTTP ' + r.status)
  point(r.json(), id)
  await tools.capture.save('point', r)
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
