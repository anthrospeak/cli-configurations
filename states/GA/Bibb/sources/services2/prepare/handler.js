const url =
  'https://services2.arcgis.com/zPFLSOZ5HzUzzTQb/arcgis/rest/services/ParcelCAMA_Current_2025/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const validId = (id) =>
  typeof id === 'string' && /^[A-Z]\d{3}[A-Z0-9]{4,6}$/.test(id)
function query(id) {
  return {
    where: ["PARCEL_NO_1='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    geometryPrecision: ['7'],
    f: ['json'],
  }
}
function parcel(data, id) {
  const row = data.features?.[0],
    a = row?.attributes
  if (
    !validId(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !a ||
    clean(a.PARCEL_NO_1) !== id ||
    clean(a.NWPARID) !== id ||
    [a.MAP_ROUTE, a.MAP_ROUTE_1].some(
      (v) => clean(v).replace('-', '') !== id,
    ) ||
    (clean(a.parcel_no) && clean(a.parcel_no).replace('-', '') !== id) ||
    !Number.isSafeInteger(a.REALKEY_1) ||
    a.REALKEY_1 <= 0 ||
    a.OBJKEY !== a.REALKEY_1 ||
    (a.realkey && a.realkey !== a.REALKEY_1)
  )
    throw Error('Expected one matching Bibb CAMA parcel')
  return row
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !validId(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Supply only a Bibb parcel_id string')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (response.status !== 200)
    throw Error('Bibb parcel HTTP ' + response.status)
  parcel(response.json(), id)
  await tools.capture.save('parcel', response)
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
