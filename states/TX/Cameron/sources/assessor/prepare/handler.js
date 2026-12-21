// Cameron Appraisal District via City of Brownsville GIS, Esri ArcGIS item 222551651b654cbf90d348b8ac8cd3be.
// https://www.esri.com/en-us/legal/overview. Provisional roll. Exclude all owner and mailing columns.
const url =
  'https://services2.arcgis.com/6oaLMZEZlktbQpyi/arcgis/rest/services/CameronCAD_Parcels_05142025/FeatureServer/0/query'
const fields =
  'PROP_ID,pID,GEO_ID,geoID,propType,pYear,situsNo,sitPfx,sitStr,sitSfx,sitCity,sitZip,situsDispl,subDesc,lvgArea,yrBuilt,acres,sqFt,legal1,deedRecDt,deedDt,deedType,volume,page,docNum,lndHS,lndNHS,agMkt,impHS,impNHS,market,agUse,agLoss,appraised,capLoss,assessed,exportDt'
const valid = (id) => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const query = (id) => ({
  where: ['PROP_ID=' + id],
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
    !Number.isSafeInteger(p.PROP_ID) ||
    String(p.PROP_ID) !== id ||
    p.pID !== p.PROP_ID ||
    typeof p.GEO_ID !== 'string' ||
    !p.GEO_ID.trim() ||
    p.geoID !== p.GEO_ID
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
