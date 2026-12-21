const url = 'https://services6.arcgis.com/ZxotJxQo35Sx0jNg/arcgis/rest/services/Belton_Lots/FeatureServer/50/query'

const fields = 'PARCELID,Address,HseNum,City,State,Zip,Class,Legal,Lot,Block,SubDiv,Section_,DeedAcre,SaleDate'
const validId = id => typeof id === 'string' && /^(?!0+$)\d{18}$/.test(id)
function query(id) {
  return {
    f: ['json'], where: ["PARCELID='" + id + "'"], outFields: [fields],
    returnGeometry: ['true'], returnCentroid: ['true'], outSR: ['4326'],
    resultRecordCount: ['2'],
  }
}
function matches(data, id) {
  const a = data?.features?.[0]?.attributes
  return !data?.error && !data?.exceededTransferLimit &&
    Array.isArray(data?.features) && data.features.length === 1 &&
    a?.PARCELID === id && Object.keys(a).length === fields.split(',').length &&
    fields.split(',').every(k => Object.hasOwn(a, k))
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (Object.keys(params ?? {}).length || keys.length !== 1 ||
      !['parcel_id', 'request_identifier'].includes(keys[0]) || !validId(id))
    throw Error('Expected a single string parcel identifier')
  const res = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (res.status !== 200 || !matches(res.json(), id))
    throw Error('Missing, ambiguous or invalid parcel response')
  await tools.capture.save('source', res)
}
