// Tennessee Comptroller, Division of Property Assessments, Public Use service.
// Noncommercial graphical reference only. Preserve GISLINK including padding.
const url = 'https://services1.arcgis.com/YuVBSS7Y1of2Qud1/arcgis/rest/services/Tennessee_Property_Boundaries_Public_Use/FeatureServer/0/query'
const fields = 'COUNTY_ID,COUNTY_NAME,GISLINK,PARCELID,CMAP,GP,PARCEL,ADDRESS,DEEDAC,SUBDIV,LOT,PARCEL_TYPE'
const valid = id => typeof id === 'string' && /^001(?!000)\d{3}[ A-Z] [ A-Z] (?!00000)\d{5}$/.test(id)
const query = id => ({
  where: [`COUNTY_ID=1 AND GISLINK='${id}'`],
  outFields: [fields], returnGeometry: ['true'], outSR: ['4326'], f: ['json'],
})
function parcel(data, id) {
  if (data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features) ||
      data.features.length !== 1) return null
  const p = data.features[0]?.attributes
  if (!p || p.GISLINK !== id || p.COUNTY_ID !== 1 || p.COUNTY_NAME !== 'Anderson' ||
      Object.keys(p).length !== fields.split(',').length ||
      !fields.split(',').every(key => Object.hasOwn(p, key)) ||
      typeof p.CMAP !== 'string' || (p.GP != null && typeof p.GP !== 'string') ||
      p.CMAP.trim() !== id.slice(3, 7).trim() || (p.GP ?? '').trim() !== id[8].trim() ||
      p.PARCEL !== id.slice(10, 13) + '.' + id.slice(13) ||
      typeof p.PARCELID !== 'string' || !/^001 .{12} 000 20\d{2}$/.test(p.PARCELID) ||
      p.PARCELID.slice(4, 16) !== id.slice(3)) return null
  return p
}
export async function fetch({input, params, tools}) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      !valid(id) || Object.keys(params ?? {}).length) throw Error('INVALID_GISLINK')
  const response = await tools.http.request({url, method: 'GET', multiValueQueryString: query(id)})
  if (response.status !== 200 || !parcel(response.json(), id)) throw Error('INVALID_PARCEL')
  await tools.capture.save('boundary', response)
}
