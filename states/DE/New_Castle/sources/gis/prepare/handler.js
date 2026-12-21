const url = 'https://gis.nccde.org/agsserver/rest/services/BaseMaps/Base_Layers/MapServer/0/query'
const query = (id) => ({
  where: ["PRCLID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function record(data, id) {
  const f = data.features?.[0],
    a = f?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.PRCLID !== id ||
    a.PARCELNO !== id ||
    a.SHORTPRCL !== id ||
    a.EXPDATE != null ||
    a.PRIMADDR !== 'Y' ||
    a.PROPSTATE !== 'DE' ||
    !a.ADDRESS?.trim() ||
    !/[1-9]/.test(a.STNO)
  )
    throw Error('Expected one active parcel with matching identifiers and numbered primary address')
  return f
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{10}$/.test(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a ten-digit parcel_id string is accepted')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (response.status !== 200) throw Error('New Castle GIS HTTP ' + response.status)
  record(response.json(), input.parcel_id)
  await tools.capture.save('record', response)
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
