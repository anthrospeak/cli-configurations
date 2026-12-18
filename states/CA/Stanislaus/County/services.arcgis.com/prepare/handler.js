const layer = 'https://services.arcgis.com/EeYBJFxLdUojipYa/arcgis/rest/services/Public_Parcels/FeatureServer/0/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Missing, ambiguous or incomplete Stanislaus parcel')
  const feature = data.features[0]
  if (typeof id !== 'string' || !/^\d{9}$/.test(id) || /^0+$/.test(id) || feature.attributes?.APN !== id)
    throw Error('APN mismatch')
  if (data.spatialReference?.wkid !== 4326) throw Error('Unexpected coordinate system')
  return feature
}

export async function fetch({input, params, tools}) {
  const id = input?.parcel_id
  if (Object.keys(params ?? {}).length || Object.keys(input ?? {}).join() !== 'parcel_id' ||
      typeof id !== 'string' || !/^\d{9}$/.test(id) || /^0+$/.test(id))
    throw Error('Expected only parcel_id as a nine-digit APN')
  const response = await tools.http.request({
    url: layer, method: 'GET',
    multiValueQueryString: {
      where: ["APN='" + id + "'"], outFields: ['*'], returnGeometry: ['true'],
      returnCentroid: ['true'], outSR: ['4326'], f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Parcel HTTP ' + response.status)
  parcel(response.json(), id)
  await tools.capture.save('parcel', response)
}
