const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:NOT AVAILABLE|NO SITUS|UNDETERMINED|UNDEFINED|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO STREET|NO NAME|N\/?A|NOT APPLICABLE|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw Error('Conflicting units')
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Missing or ambiguous address')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'Jefferson' } : {}),
    country_code: 'US',
  }
}

const service = 'https://eweb.jeffparish.net/arcgis/rest/services/JPFeatures2025/MapServer/'
function query(layer, where, fields) {
  return {
    url: service + layer + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: [layer === 8 ? 'true' : 'false'],
      ...(layer === 8 ? { outSR: ['4326'] } : {}),
      f: ['json'],
    },
  }
}
function parcelQuery(id) {
  if (typeof id !== 'string' || !/^[A-Z]{1,6}-[1-9]\d{0,8}[A-Z]?$/.test(id))
    throw Error('Expected Jefferson SITE_ID')
  return query(8, "SITE_ID='" + id + "'", '*')
}
// Follow the parcel and building keys within this map service only. Exclude utility accounts.
const addressQuery = (p) =>
  query(
    46,
    'PARCEL_GID=' + p.GDO_GID,
    'PARCEL_GID,DEV_SITE_ID,ADDRESS,STREET,PREDIR,STREET_NAME,ST_TYPE,SUFDIR,SUITE,FLOOR,AREA_NAME,ZIP,LATITUDE,LONGITUDE,BLDGNUM,BLDG_GID,ACTIVE_ADD,TYPE_ADD,FLOOD_ZONE',
  )
const buildingQuery = (a) =>
  query(
    2,
    'GDO_GID=' + a.BLDG_GID,
    'GDO_GID,DEV_SITE_ID,ADDRESS,STREET,BLDGNUM,NO_FLOORS,TOTAL_FLOOR_AREA,SCD',
  )
function one(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    !data.features[0].attributes
  )
    throw Error('Missing or ambiguous GIS record')
  return data.features[0]
}
function parcel(data, id) {
  const f = one(data),
    p = f.attributes
  if (
    p.SITE_ID !== id ||
    !Number.isSafeInteger(p.GDO_GID) ||
    p.GDO_GID < 1 ||
    data.spatialReference?.wkid !== 4326 ||
    !f.geometry?.rings?.length
  )
    throw Error('Conflicting parcel or geometry')
  return p
}
function point(latitude, longitude) {
  if (
    !Number.isFinite(latitude) ||
    latitude < 29.15 ||
    latitude > 30.12 ||
    !Number.isFinite(longitude) ||
    longitude < -90.48 ||
    longitude > -89.84
  )
    throw Error('Invalid Jefferson coordinate')
  return { latitude, longitude }
}
function situs(data, p) {
  const a = one(data).attributes
  if (
    a.PARCEL_GID !== p.GDO_GID ||
    a.DEV_SITE_ID !== p.SITE_ID ||
    !Object.hasOwn(a, 'SUITE') ||
    a.FLOOR != null ||
    /^(N|NO|INACTIVE|0)$/.test(clean(a.ACTIVE_ADD)) ||
    !a.STREET_NAME ||
    clean(a.STREET) !==
      [a.PREDIR, a.STREET_NAME, a.ST_TYPE, a.SUFDIR].map(clean).filter(Boolean).join(' ') ||
    !/^700\d\d$/.test(clean(a.ZIP)) ||
    !a.AREA_NAME ||
    !/^\d+[A-Z]?$/.test(clean(a.ADDRESS)) ||
    (a.BLDG_GID != null && (!Number.isSafeInteger(a.BLDG_GID) || a.BLDG_GID <= 0))
  )
    throw Error('Missing or contradictory address fields')
  const site = address(a.ADDRESS + ' ' + a.STREET, clean(a.AREA_NAME), clean(a.ZIP), a.SUITE)
  if (site.street_name !== clean(a.STREET_NAME)) throw Error('Ambiguous street name')
  return { a, site, coords: point(a.LATITUDE, a.LONGITUDE) }
}
function building(data, a) {
  const b = one(data).attributes
  if (
    b.GDO_GID !== a.BLDG_GID ||
    b.DEV_SITE_ID !== a.DEV_SITE_ID ||
    b.BLDGNUM !== a.BLDGNUM ||
    clean(a.ADDRESS) !== clean(b.ADDRESS) ||
    clean(a.STREET) !== clean(b.STREET)
  )
    throw Error('Building does not match parcel address')
  return b
}

async function acquireParcel({ input, tools, params }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is supported')
  const id = input.parcel_id

  async function get(name, q) {
    const r = await tools.http.request(q)
    if (r.status !== 200) throw Error('GIS HTTP ' + r.status)
    const data = r.json()
    await tools.capture.save(name, r)
    return data
  }
  const p = parcel(await get('parcel', parcelQuery(id)), id)
  const { a } = situs(await get('address', addressQuery(p)), p)
  if (a.BLDG_GID) building(await get('building', buildingQuery(a)), a)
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
