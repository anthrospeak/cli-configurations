// Jefferson Central Appraisal District, Esri item b3b34fc3040e47d19d994f72e00a4913.
// https://www.esri.com/en-us/legal/overview. Request only site and appraisal evidence.
const url =
  'https://services.arcgis.com/ZXAF35aJr7XcgDMv/arcgis/rest/services/Parcel_JeffersonCAD/FeatureServer/0/query'
const fields =
  'L35Tax_Parcel_No,L35Tax_Prop_ID,prop_id,geo_id,situs_display,situs,situs_stre,situs_st_1,situs_st_2,situs_city,situs_stat,situs_zip,legal_desc,abs_subdv1,legal_acre,YrBlt,prop_val_yr,market,deed_dt,deed_type_cd,deed_num,Volume,Page'
const valid = (id) => typeof id === 'string' && /^\d{9}$/.test(id) && !/^0+$/.test(id)
const query = (id) => ({
  where: ["L35Tax_Parcel_No = '" + id + "'"],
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
    p.L35Tax_Parcel_No !== id ||
    !Number.isSafeInteger(p.prop_id) ||
    String(p.prop_id).padStart(9, '0') !== id ||
    p.L35Tax_Prop_ID !== p.prop_id ||
    typeof p.geo_id !== 'string' ||
    !p.geo_id.trim()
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
