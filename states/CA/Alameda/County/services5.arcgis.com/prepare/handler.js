const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
const parcels = root + 'Parcels/FeatureServer/0/query'

export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    Object.keys(params ?? {}).length ||
    typeof id !== 'string' ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !/^\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?$/.test(id)
  )
    throw Error('Expected only parcel_id with a string Alameda print APN')
  const url = parcels
  const name = 'parcel'

  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["APN='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
  const data = response.json()
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.some((f) => f.attributes?.APN?.trim() !== id)
  )
    throw Error('Incomplete or mismatched ' + name)
  if (data.features.length !== 1) throw Error('Expected one county parcel')
  await tools.capture.save(name, response)
}
