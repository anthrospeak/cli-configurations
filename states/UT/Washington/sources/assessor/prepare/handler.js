// Washington County LIR, UGRC SGID via Esri ArcGIS, item 3685a5539be649079d6d4d3f229972c4.
// https://gis.utah.gov/documentation/policy/license/ — CC BY 4.0. Site and tax roll fields only.
const url =
  'https://services1.arcgis.com/99lidPhWCzftIe9K/ArcGIS/rest/services/Parcels_Washington_LIR/FeatureServer/0/query'
const fields =
  'COUNTY_NAME,COUNTY_ID,PARCEL_ID,PARCEL_ADD,PARCEL_CITY,PARCEL_ACRES,PROP_CLASS,HOUSE_CNT,SUBDIV_NAME,BUILT_YR,EFFBUILT_YR,CURRENT_ASOF,TOTAL_MKT_VALUE,LAND_MKT_VALUE'
const valid = (id) =>
  typeof id === 'string' && /^[A-Za-z0-9 ._:/#&+,-]{1,50}$/.test(id) && /[1-9]/.test(id)
const query = (id) => ({
  where: ["PARCEL_ID = '" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
})
// Some APNs resolve to several polygons or classes. Do not select or merge them.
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
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    p.PARCEL_ID !== id ||
    p.COUNTY_NAME !== 'Washington County' ||
    p.COUNTY_ID !== '27'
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
