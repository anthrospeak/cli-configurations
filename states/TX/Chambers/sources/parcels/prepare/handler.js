// City of Baytown, Parcels (ArcGIS item 2adbad5183de45c8bf90cf9d0b7c5e97).
// Use the city's string ParcelID, never convert a CAD account or use mailing fields.
const url =
  'https://services8.arcgis.com/2iaYWEMdQLPv0ZUw/arcgis/rest/services/Parcels/FeatureServer/0/query'
const fields = 'ParcelID,County,PropertyAd,PropertyCi,PropertySt,PropertyZi,LegalDescr'
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{1,13}$/.test(id)
const query = (id) => ({
  where: ["County='Chambers' AND ParcelID='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
})
function parcel(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null
  const p = data.features[0]?.attributes
  const keys = fields.split(',')
  if (
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    p.ParcelID !== id ||
    p.County !== 'Chambers'
  )
    return null
  return p
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (response.status !== 200) throw Error('PARCEL_SERVICE_HTTP_FAILURE')
  let data
  try {
    data = response.json()
  } catch {
    throw Error('INVALID_PARCEL_SERVICE_JSON')
  }
  if (!parcel(data, id)) throw Error('INVALID_PARCEL_SERVICE_PARCEL')
  await tools.capture.save('parcel', response)
}
