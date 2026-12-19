const url = 'https://gis.orangecountync.gov/arcgis/rest/services/WebIdentifyService/MapServer/find'
const valid = id => typeof id === 'string' && /^(?!0{10})\d{10}$/.test(id)
const query = id => ({searchText:[id],searchFields:['PIN'],layers:['0,6'],contains:['false'],returnGeometry:['true'],sr:['4326'],f:['json']})
const clean = v => v == null || v === 'Null' ? '' : v.trim().replace(/\s+/g,' ').toUpperCase()
function record(data,id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || data.results?.length !== 2 ||
      data.results.some(r => r.value !== id || r.foundFieldName !== 'PIN' || r.attributes.PIN !== id)) throw Error('Expected one parcel and one site in the Orange PIN result')
  const parcel = data.results.find(r => r.layerId === 6 && r.layerName === 'Parcels')
  const site = data.results.find(r => r.layerId === 0 && r.layerName === 'Addresses')
  const a = site?.attributes, p = parcel?.attributes
  if (p?.PINSTATUS !== 'ACTIVE' || a?.Status !== 'Active' || a.County !== 'ORANGE COUNTY' || a.Country !== 'US' || a.State !== 'NC' ||
      a.PrimaryFlag !== 'YES' || !clean(a.Add_St)) throw Error('Missing or inactive Orange County site')
  return {p,a,parcel,site}
}
export async function fetch({input,params,tools}) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length) throw Error('Expected only a ten-digit Orange parcel_id')
  // One direct exact-PIN find in the county identify service. No follow-up queries.
  const result = await tools.http.request({method:'GET',url,multiValueQueryString:query(id)})
  if (result.status !== 200) throw Error('Orange County GIS HTTP '+result.status)
  record(result.json(),id)
  await tools.capture.save('pin',result)
}
