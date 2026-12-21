export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id
  if (typeof id !== 'string' || !/^[A-Z0-9]{3}[A-Z0-9-][0-9]{8}$/.test(id) ||
      Object.keys(input).length !== 1 || Object.keys(params ?? {}).length)
    throw Error('Expected only a Henry County parcel_id string')
  const response = await tools.http.request({
    url: 'https://services1.arcgis.com/W8nsWsU3ZKxVPuk7/arcgis/rest/services/HenryCountyParcels/FeatureServer/0/query',
    multiValueQueryString: {
      f: ['json'], where: ["PARCEL_ID='" + id + "'"], outFields: ['*'],
      returnGeometry: ['true'], outSR: ['4326'], geometryPrecision: ['7'],
    },
  })
  if (response.status !== 200) throw Error('Henry parcels HTTP ' + response.status)
  const gis = response.json()
  if (gis.error || gis.exceededTransferLimit || gis.features?.length !== 1 ||
      gis.features[0]?.attributes?.PARCEL_ID !== id)
    throw Error('No unique matching Henry County parcel')
  await tools.capture.save('county', response)
}
