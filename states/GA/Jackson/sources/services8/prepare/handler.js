const base =
  'https://services8.arcgis.com/bcbi4lYRFOsss0F5/arcgis/rest/services/jackson_baselayers/FeatureServer/'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const bad =
  /\b(?:VACANT|UNKNOWN|UNK|UNNAMED|UNASSIGNED|UNAVAILABLE|NONE|NO NAME|NO ADDRESS|NO STREET|TBD|NULL|N\/A|NA|NOT ASSIGNED|REDACTED|VARIOUS|MULTIPLE|TEST|PO BOX|P O BOX|UNDEFINED|NONAME|X+)\b/
const valid = (id) =>
  typeof id === 'string' &&
  /^\d{3}[A-Z0-9]{0,2} +\d{3}[A-Z0-9]{0,4}$/.test(id) &&
  id.lastIndexOf(' ') === 6 &&
  /[1-9]/.test(id)
function request(layer, where, extra = {}) {
  return {
    method: 'GET',
    url: base + layer + '/query',
    multiValueQueryString: {
      where: [where],
      outFields: ['*'],
      returnGeometry: [String(layer !== 14)],
      outSR: ['4326'],
      f: ['json'],
      ...extra,
    },
  }
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete GIS response')
  return data.features
}
function parcel(data, id) {
  const rows = features(data),
    a = rows[0]?.attributes
  if (
    !valid(id) ||
    rows.length !== 1 ||
    a?.PARCEL_NO !== id ||
    a.tax_id !== id ||
    a.MAPID.trim() !== id.split(' ')[0] ||
    a.PIN.trim() !== id.slice(7) ||
    !Number.isInteger(a.HOUSE_NO) ||
    a.HOUSE_NO <= 0 ||
    /^9{5,}$/.test(a.HOUSE_NO) ||
    !clean(a.STREET_NAM) ||
    bad.test(clean(a.STREET_NAM)) ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw Error('Missing, ambiguous or conflicting Jackson parcel')
  const rings = rows[0].geometry?.rings
  if (
    !rings?.length ||
    rings.some(
      (r) =>
        r.length < 4 ||
        r[0].join() !== r.at(-1).join() ||
        r.some(
          ([x, y]) =>
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            x < -83.9 ||
            x > -83.29 ||
            y < 33.93 ||
            y > 34.33,
        ),
    )
  )
    throw Error('Invalid Jackson boundary')
  return { a, rings }
}
// This service leaves Parcel_ID blank on Addressing. Scope the query to the
// returned parcel's bounds. Transform also checks the exact polygon and street.
function addressRequest({ a, rings }) {
  const points = rings.flat(),
    x = points.map((p) => p[0]),
    y = points.map((p) => p[1])
  return request(0, 'NUMBER_=' + a.HOUSE_NO, {
    geometryType: ['esriGeometryEnvelope'],
    inSR: ['4326'],
    geometry: [[Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)].join(',')],
    spatialRel: ['esriSpatialRelIntersects'],
  })
}
function zoning(data, id) {
  const rows = features(data)
  if (rows.length > 1 || rows.some((r) => r.attributes.TAX_ID !== id))
    throw Error('Conflicting Jackson zoning')
  return rows[0]?.attributes
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Expected only parcel_id with county padding')
  async function read(name, query) {
    const res = await tools.http.request(query)
    if (res.status !== 200) throw Error('Jackson GIS HTTP ' + res.status)
    const data = res.json()
    features(data)
    await tools.capture.save(name, res)
    return data
  }
  const record = parcel(await read('parcel', request(9, "PARCEL_NO='" + id + "'")), id)
  zoning(await read('zoning', request(14, "TAX_ID='" + id + "'")), id)
  await read('situs', addressRequest(record))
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
