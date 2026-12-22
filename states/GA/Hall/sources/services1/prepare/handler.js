const url =
  'https://services1.arcgis.com/3t0UAc8xSMWWaD2c/arcgis/rest/services/parcel_owner_public/FeatureServer/0/query'
const clean = (x) => x?.trim().replace(/\s+/g, ' ') || null
const directions = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
}
function direction(word) {
  return (
    directions[word] || (/^(N|S|E|W|NW|NE|SE|SW)$/.test(word) ? word : null)
  )
}
const suffixes = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  COVE: 'Cv',
  CROSSING: 'Xing',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  LOOP: 'Loop',
  PARK: 'Park',
  PARKWAY: 'Pkwy',
  PATH: 'Path',
  PLACE: 'Pl',
  POINT: 'Pt',
  RIDGE: 'Rdg',
  ROAD: 'Rd',
  RUN: 'Run',
  STREET: 'St',
  TERRACE: 'Ter',
  TRACE: 'Trce',
  TRAIL: 'Trl',
  VIEW: 'Vw',
  WAY: 'Way',
  CREEK: 'Crk',
  BEND: 'Bnd',
  PASS: 'Pass',
  WALK: 'Walk',
  LANDING: 'Lndg',
  GLEN: 'Gln',
  SQUARE: 'Sq',
  GROVE: 'Grv',
  HILLS: 'Hls',
  OVERLOOK: null,
}
function pin(id) {
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9][A-Z0-9 ]{4,18}[A-Z0-9]$/.test(id) ||
    !/[1-9]/.test(id)
  )
    throw Error('Supply the text PIN with its original internal spacing')
  return id
}
function address(line, city, zip, unit, direct) {
  const invalid =
    /\b(UNKNOWN|UNK|NULL|NONE|TBD|NA|NO ADDRESS|NOT ASSIGNED|UNASSIGNED|UNNAMED|VACANT|REDACTED|WITHHELD|EXEMPT|PO BOX|P O BOX|UNAVAILABLE|CONFIDENTIAL)\b/
  if (
    !line ||
    !city ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    !/^30\d{3}$/.test(zip) ||
    invalid.test([line, city, unit].join(' '))
  )
    throw Error('Missing or invalid address')
  const words = line.split(' '),
    number = words.shift()
  let post = direction(words[words.length - 1])
  if (post) words.pop()
  if (direct && (!direction(direct) || direction(direct) !== post))
    throw Error('Site direction conflict')
  const last = words[words.length - 1]
  const suffix =
    suffixes[last] ||
    Object.values(suffixes).find((x) => x?.toUpperCase() === last) ||
    null
  if (suffix && words.length > 1) words.pop()
  else if (last !== 'OVERLOOK') throw Error('Unrecognized street ending')
  const pre = words.length > 1 ? direction(words[0]) : null
  if (pre) words.shift()
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(APT|UNIT|STE|SUITE|BLDG|LOT|N|E|S|W|NE|NW|SE|SW)\b/.test(name) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        /^(0+|APT|STE|UNIT|SUITE)$/.test(unit)))
  )
    throw Error('Missing or ambiguous house number, street or unit')
  return {
    country_code: 'US',
    state_code: 'GA',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}
function parcel(body, id) {
  if (
    body.error ||
    body.exceededTransferLimit ||
    !Array.isArray(body.features) ||
    body.features.length !== 1
  )
    throw Error('Expected one complete Hall parcel')
  const { attributes: a, geometry } = body.features[0]
  if (a.PIN !== pin(id) || a.NO_RELEASE !== 0)
    throw Error('Wrong PIN or release not allowed')
  const site = address(
    clean(a.SITE_LOCATION),
    clean(a.SITE_CITY),
    clean(a.ZIP),
    clean(a.SITE_UNIT),
    clean(a.SITE_DIRECT),
  )
  const rings = geometry?.rings
  if (
    body.geometryType !== 'esriGeometryPolygon' ||
    body.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length
  )
    throw Error('Expected WGS84 parcel boundary')
  for (const ring of rings) {
    if (
      ring.length < 4 ||
      ring[0].join() !== ring[ring.length - 1].join() ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x <= -84.2 ||
          x >= -83.5 ||
          y <= 34 ||
          y >= 34.7,
      )
    )
      throw Error('Invalid Hall boundary')
  }
  return { a, site: { ...site, county_name: 'Hall' }, rings }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id')
  const id = pin(input.parcel_id)
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Hall GIS HTTP ' + reply.status)
  parcel(reply.json(), id)
  await tools.capture.save('parcel', reply)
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
