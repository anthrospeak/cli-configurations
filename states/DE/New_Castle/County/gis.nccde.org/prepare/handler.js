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
export async function fetch({ input, params, tools }) {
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
