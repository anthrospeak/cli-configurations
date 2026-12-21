const url =
  'https://maps.spartanburgcounty.org/server/rest/services/GIS/CAMA_Parcels/FeatureServer/0/query'
export async function fetch({ input, params, tools, ...extra }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !/^[1-9]-[0-9A-Z]{2}-[0-9A-Z]{2}-\d{3}\.\d{2}$/.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    Object.keys(extra).length
  )
    throw Error('Only a Spartanburg map number in parcel_id is supported')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["MAPNUMBER='" + id + "'"],
      outFields: ['*'],
      outSR: ['4326'],
      returnGeometry: ['true'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('CAMA unavailable')
  const data = response.json()
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.features[0].attributes?.MAPNUMBER !== id
  )
    throw Error('Missing, ambiguous or conflicting Spartanburg parcel')
  await tools.capture.save('cama', response)
}
