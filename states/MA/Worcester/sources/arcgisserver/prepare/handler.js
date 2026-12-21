// MassGIS L3_ASSESS. LOC_ID can identify multiple assessment rows for condos.
const service =
  'https://arcgisserver.digital.mass.gov/arcgisserver/rest/services/AGOL/MassachusettsPropertyTaxParcels/FeatureServer/'
const towns = [
  11, 15, 17, 21, 28, 32, 34, 39, 45, 54, 64, 77, 80, 84, 97, 103, 110, 124,
  125, 134, 138, 140, 147, 151, 153, 162, 179, 185, 186, 188, 202, 212, 215,
  216, 222, 226, 228, 234, 235, 241, 255, 257, 271, 277, 278, 280, 282, 287,
  290, 294, 303, 304, 311, 316, 321, 323, 328, 332, 343, 348,
]
const scope = 'TOWN_ID IN (' + towns.join(',') + ')'
const clean = (s) =>
  s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' ')
const locId = (id) =>
  typeof id === 'string' && /^[FM]_\d{5,7}_\d{6,8}$/.test(id)
// MA_PROP_ID is MassGIS's unique assessor record key, including individual units.
const validId = (id) =>
  locId(id) ||
  (typeof id === 'string' &&
    /^M[0-9]{3}_[A-Z0-9][A-Z0-9 ._/-]{0,29}$/.test(id) &&
    id === id.trim() &&
    towns.includes(Number(id.slice(1, 4))))
function parcelQuery(id) {
  if (!validId(id)) throw Error('Expected MassGIS LOC_ID or MA_PROP_ID')
  return {
    where: [
      scope + ' AND ' + (locId(id) ? 'LOC_ID' : 'MA_PROP_ID') + "='" + id + "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Invalid or incomplete MassGIS reply')
  return data.features
}
function assessment(data, id) {
  const features = rows(data)
  if (features.length !== 1)
    throw Error('Expected one Worcester assessment, including unit')
  const a = features[0].attributes
  if (
    !locId(a.LOC_ID) ||
    (locId(id) ? a.LOC_ID : a.MA_PROP_ID) !== id ||
    !towns.includes(a.TOWN_ID) ||
    !Number.isSafeInteger(a.OBJECTID) ||
    !Number.isSafeInteger(a.FY) ||
    a.FY < 1900 ||
    a.FY > 2100 ||
    !clean(a.PROP_ID) ||
    clean(a.MA_PROP_ID) !==
      'M' + String(a.TOWN_ID).padStart(3, '0') + '_' + clean(a.PROP_ID)
  )
    throw Error('Conflicting Worcester assessment identifiers')
  return a
}
function boundaryQuery(a) {
  return {
    where: ['TOWN_ID=' + a.TOWN_ID + " AND LOC_ID='" + a.LOC_ID + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function boundary(data, a) {
  const features = rows(data)
  if (
    features.some(
      ({ attributes: b }) =>
        b.LOC_ID !== a.LOC_ID || b.TOWN_ID !== a.TOWN_ID || b.NO_MATCH === 'Y',
    )
  )
    throw Error('Unmatched tax parcel polygon')
  // The schema has no holes or multipart geometry.
  if (features.length !== 1 || features[0].geometry?.rings?.length !== 1)
    return null
  const ring = features[0].geometry.rings[0]
  if (
    data.spatialReference?.wkid !== 4326 ||
    ring.length < 4 ||
    String(ring[0]) !== String(ring[ring.length - 1]) ||
    new Set(ring.map(String)).size < 3 ||
    ring.some(
      ([x, y]) =>
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        x < -72.5 ||
        x > -71.4 ||
        y < 41.9 ||
        y > 42.8,
    )
  )
    throw Error('Invalid Worcester boundary')
  return {
    polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
  }
}
function date(a) {
  const d = clean(a.LS_DATE)
  if (
    !/^(?:18|19|20)\d{6}$/.test(d) ||
    ['18991230', '18991231', '19000101', '19700101'].includes(d) ||
    Number(d.slice(0, 4)) > a.FY
  )
    return null
  const iso = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6)
  const parsed = new Date(iso)
  return Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === iso
    ? iso
    : null
}
function allocationQuery(a) {
  if (
    !date(a) ||
    !/^\d{8}$/.test(a.LS_DATE) ||
    !Number.isSafeInteger(a.LS_PRICE) ||
    a.LS_PRICE <= 1
  )
    return null
  // A repeated date/amount or recorded reference is not a per-parcel allocation.
  const clauses = [
    "(LS_DATE='" + a.LS_DATE + "' AND LS_PRICE=" + a.LS_PRICE + ')',
  ]
  if ([a.LS_BOOK, a.LS_PAGE].every((x) => /^\d+$/.test(x) && Number(x) > 0)) {
    const variants = (v) =>
      [
        ...new Set([
          v,
          String(Number(v)),
          v.padStart(4, '0'),
          v.padStart(5, '0'),
        ]),
      ]
        .map((x) => "'" + x + "'")
        .join(',')
    clauses.push(
      '(LS_BOOK IN (' +
        variants(a.LS_BOOK) +
        ') AND LS_PAGE IN (' +
        variants(a.LS_PAGE) +
        '))',
    )
  }
  if (/^[A-Z0-9-]+$/.test(a.REG_ID || '') && !/^0+$/.test(a.REG_ID))
    clauses.push("REG_ID='" + a.REG_ID + "'")
  return {
    where: [scope + ' AND (' + clauses.join(' OR ') + ')'],
    returnCountOnly: ['true'],
    f: ['json'],
  }
}
function count(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid sale allocation count')
  return data.count
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is supported')
  async function query(name, layer, filters, check) {
    const reply = await tools.http.request({
      url: service + layer + '/query',
      method: 'GET',
      multiValueQueryString: filters,
    })
    if (reply.status !== 200) throw Error('MassGIS HTTP ' + reply.status)
    const result = check(reply.json())
    await tools.capture.save(name, reply)
    return result
  }
  const id = input.parcel_id
  const a = await query('source', 4, parcelQuery(id), (data) =>
    assessment(data, id),
  )
  if (locId(id))
    await query('boundary', 1, boundaryQuery(a), (data) => boundary(data, a))
  const filters = allocationQuery(a)
  if (filters) await query('allocation', 4, filters, count)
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
