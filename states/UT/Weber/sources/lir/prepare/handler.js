// Utah UGRC SGID, Weber County LIR via Esri, item 9d7e4ec3b1a64f6d8b5e7ad76339e703.
// https://gis.utah.gov/documentation/policy/license/ (CC BY 4.0). Selected fields only.
const url =
  'https://services1.arcgis.com/99lidPhWCzftIe9K/ArcGIS/rest/services/Parcels_Weber_LIR/FeatureServer/0/query'
const fields =
  'COUNTY_NAME,COUNTY_ID,PARCEL_ID,PARCEL_ADD,PARCEL_CITY,PARCEL_ACRES,PROP_CLASS,CURRENT_ASOF,TOTAL_MKT_VALUE,LAND_MKT_VALUE'
const valid = (id) =>
  typeof id === 'string' && /^\d{9}$/.test(id) && /[1-9]/.test(id)
const query = (id) => ({
  where: ["PARCEL_ID = '" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
})
// One APN may have multiple features with different buildings. Never choose the first.
function parcel(data, id) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null
  const p = data.features[0]?.attributes
  const keys = fields.split(',')
  if (
    !Array.isArray(data.fields) ||
    data.fields.length !== keys.length ||
    !keys.every((k) => data.fields.some((field) => field?.name === k)) ||
    Object.keys(data.fieldAliases ?? {}).some((k) => !keys.includes(k)) ||
    Object.keys(data.features[0] ?? {}).some((k) => !['attributes', 'centroid', 'geometry'].includes(k)) ||
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    p.PARCEL_ID !== id ||
    p.COUNTY_NAME !== 'Weber County' ||
    p.COUNTY_ID !== '29'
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
  if (response.status !== 200) throw Error('ASSESSOR_HTTP_FAILURE')
  let data
  try {
    data = response.json()
  } catch {
    throw Error('INVALID_ASSESSOR_JSON')
  }
  if (!parcel(data, id)) throw Error('INVALID_ASSESSOR_PARCEL')
  await tools.capture.save('parcel', response)
}
