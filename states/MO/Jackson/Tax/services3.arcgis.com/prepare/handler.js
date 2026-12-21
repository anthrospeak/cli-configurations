const url =
  'https://services3.arcgis.com/4LOAHoFXfea6Y3Et/arcgis/rest/services/Parcel_Information/FeatureServer/1/query'
const where = (id) => "PARID='" + id + "'"
function check(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected a single complete Jackson parcel')
  const a = data.features[0].attributes
  if (
    !a ||
    a.PARID !== id ||
    a.parcel_id !== id ||
    a.Name?.replaceAll('-', '') !== id
  )
    throw Error('Parcel identifiers disagree')
  if (
    a.CloakedParcel !== 0 ||
    a.HIDENAME !== 'N' ||
    a.RetiredByRecord ||
    a.RetiredRecord ||
    a.IsSeed
  )
    throw Error('Restricted or inactive parcel')
  if (!a.PARCEL_ADDRESS?.trim()) throw Error('No property address')
  return a
}

export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{17}$/.test(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a 17-digit parcel_id string is accepted')
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [where(input.parcel_id)],
      outFields: ['*'],
      returnGeometry: ['false'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200)
    throw Error('Jackson County HTTP ' + response.status)
  check(response.json(), input.parcel_id)
  await tools.capture.save('source', response)
}
