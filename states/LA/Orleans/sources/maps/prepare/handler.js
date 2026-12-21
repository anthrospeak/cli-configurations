const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:0+ ADDRESS|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO NAME|N\/?A|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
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
    ...(county ? { county_name: 'Orleans' } : {}),
    country_code: 'US',
  }
}

const url = 'https://maps.nola.gov/server/rest/services/Assessor/Landbase_Layers/MapServer/0/query'
function query(id) {
  if (typeof id !== 'string' || !/^[1-9]\d{7}$/.test(id)) throw Error('Expected GEOPIN')
  return {
    where: ['GEOPIN=' + id],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function select(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('Expected one complete Orleans parcel')
  const { attributes: a, geometry: g } = data.features[0]
  if (
    !Number.isSafeInteger(a.GEOPIN) ||
    String(a.GEOPIN) !== id ||
    !Number.isSafeInteger(a.SITUS_NUMBER) ||
    a.SITUS_NUMBER <= 0 ||
    typeof a.SITUS_STREET !== 'string' ||
    !a.SITUS_STREET.trim() ||
    !Number.isFinite(a.ACRES) ||
    a.ACRES <= 0 ||
    !Number.isFinite(a.Shape_Area) ||
    a.Shape_Area < 1 ||
    Math.abs(a.Shape_Area - 43560 * a.ACRES) > 1
  )
    throw Error('Wrong parcel, missing situs or inconsistent area')
  const site = address(
    [a.SITUS_NUMBER, a.SITUS_DIR, a.SITUS_STREET, a.SITUS_TYPE].filter(Boolean).join(' '),
    null,
    null,
    null,
    true,
    !clean(a.SITUS_TYPE),
  )
  if (
    site.street_name !== clean(a.SITUS_STREET).replaceAll('.', '') ||
    (site.street_pre_directional_text || '') !== clean(a.SITUS_DIR)
  )
    throw Error('Conflicting situs parts')
  if (g?.rings?.length !== 1) throw Error('Expected single polygon without holes')
  const polygon = g.rings[0].map(([longitude, latitude]) => {
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < 29.85 ||
      latitude > 30.22 ||
      longitude < -90.15 ||
      longitude > -89.62
    )
      throw Error('Invalid parcel boundary')
    return { latitude, longitude }
  })
  if (
    new Set(polygon.map((p) => JSON.stringify(p))).size < 3 ||
    JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1))
  )
    throw Error('Invalid ring')
  return { site, id, a, polygon }
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id')
  const id = input.parcel_id,
    multiValueQueryString = query(id)
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (response.status !== 200) throw Error('Parcel HTTP ' + response.status)
  select(response.json(), id)
  await tools.capture.save('source', response)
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
