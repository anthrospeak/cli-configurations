const layer =
  'https://gis.berkeleycountysc.gov/arcgis/rest/services/desktop/internet_map/MapServer/4/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete Berkeley parcel')
  const p = data.features[0].attributes
  const tms = id.replace(/-/g, '')
  if (
    p.ParcelID !== id ||
    p.O_TMS !== tms ||
    (p.O_TMS_NODASH && p.O_TMS_NODASH !== tms)
  )
    throw Error('Conflicting parcel identifiers')
  return p
}

export async function fetch({ input, tools, params }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !/^\d{3}-\d{2}-\d{2}-\d{3}$/.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Only a dashed Berkeley parcel_id is accepted')
  const r = await tools.http.request({
    method: 'GET',
    url: layer,
    multiValueQueryString: {
      where: ["ParcelID='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (r.status !== 200) throw Error('Parcel layer HTTP ' + r.status)
  parcel(r.json(), id)
  await tools.capture.save('parcels', r)
}
