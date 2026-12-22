// City of Nashua 2022 revaluation project. Direct local MapLot only.
// Exclude owners, sale consideration and projected taxes.
const source = 'assessing'
const url =
  'https://services1.arcgis.com/WwJAqA4K2ienzdKW/arcgis/rest/services/Insights_Data_Assessing_2/FeatureServer/0/query'
const fields =
  'MapLot,Location,HouseNumber,Street,UseCode,YearBuilt,NumberUnits,LandValue,BldgAndOtherValues,TotalValue,RecordDate,SaleDate'
const key = 'MapLot'
const valid = (id) =>
  typeof id === 'string' && /^[A-Z0-9]+-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(id) && id.length <= 60
function select(id) {
  return { where: ["MapLot='" + id + "'"], outSR: ['4326'], returnGeometry: ['true'] }
}
function identity(a, id) {
  return a.MapLot === id
}
function request(id, issued) {
  return {
    method: 'GET',
    url,
    multiValueQueryString: {
      ...select(id, issued),
      outFields: [fields],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(data, id, issued) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false
  const a = data.features[0]?.attributes
  return (
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join() &&
    identity(a, id, issued)
  )
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]]
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]))
    throw Error('INVALID_SELECTOR')

  if (!valid(id) || Object.keys(params ?? {}).length) throw Error('INVALID_INPUT')
  const res = await tools.http.request(request(id))
  if (res.status !== 200 || !exact(res.json(), id)) throw Error('INVALID_SOURCE_RESPONSE')
  await tools.capture.save(source, res)
}
