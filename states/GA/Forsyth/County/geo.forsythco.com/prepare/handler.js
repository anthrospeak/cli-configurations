export async function fetch({ input, params = {}, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[A-Z0-9]{3,5} +[A-Z0-9]{3,6}$/.test(input.parcel_id) ||
    Object.keys(params).length
  )
    throw Error('Expected only the original string parcel_id')
  const id = input.parcel_id

  const response = await tools.http.request({
    method: 'GET',
    url: 'https://geo.forsythco.com/gis/rest/services/Public/Tax_Parcel/FeatureServer/0/query',
    multiValueQueryString: {
      where: ["PARCELID='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['false'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Parcel HTTP ' + response.status)
  const data = response.json()
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.features[0].attributes?.PARCELID !== id
  )
    throw Error('Missing or ambiguous tax parcel')
  await tools.capture.save('gis', response)
}
