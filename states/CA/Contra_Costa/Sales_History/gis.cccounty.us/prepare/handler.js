const url =
  'https://gis.cccounty.us/arcgis/rest/services/CCMAP/Assessment_Parcels_ArcPro/MapServer/0/query'
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one assessment parcel')
  const row = data.features[0].attributes
  if (row?.APN !== id || row.parcel_dashes !== id.match(/.../g).join('-'))
    throw Error('APN mismatch')
  return data.features[0]
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{9}$/.test(input.parcel_id) ||
    input.parcel_id === '000000000' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only a nine-digit Contra Costa APN')
  const id = input.parcel_id
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["APN='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('CCMAP HTTP ' + reply.status)
  parcel(reply.json(), id)
  await tools.capture.save('assessment', reply)
}
