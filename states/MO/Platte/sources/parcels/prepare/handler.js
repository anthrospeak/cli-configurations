const base = 'https://services1.arcgis.com/KmJDXpGrpwi7VXID/arcgis/rest/services/'
const valid = id => typeof id === 'string' && /^(?!0+[-.0]+$)\d{2}-\d\.\d-\d{2}-\d{3}-\d{3}-\d{3}\.\d{3}$/.test(id)
function request(layer, id) {
  const [service, key, fields] = layer
  return {
    url: base + service + '/query', method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"], outFields: [fields], f: ['json'], resultRecordCount: ['2'],
      returnGeometry: [key === 'PARCELNUM' ? 'true' : 'false'],
      ...(key === 'PARCELNUM' ? { returnCentroid: ['true'], outSR: ['4326'] } : {}),
    },
  }
}
function single(data, layer, id) {
  if (data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features) ||
      data.features.length !== 1) return null
  const a = data.features[0]?.attributes
  if (a?.[layer[1]] !== id || Object.keys(a).sort().join() !== layer[2].split(',').sort().join()) return null
  return a
}
const parcels = ['GovBuilt_Parcels/FeatureServer/30', 'PARCELNUM',
  'PARCELNUM,SITUS_Address,LEGAL,SUBDIV,SECTION,TOWNSHIP,PCLRANGE,BLOCK,LOT,LANDACRES']

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      !valid(id) || Object.keys(params ?? {}).length) throw Error('Expected one exact Platte APN')
  const response = await tools.http.request(request(parcels, id))
  if (response.status !== 200 || !single(response.json(), parcels, id))
    throw Error('Missing, ambiguous or inconsistent Platte GIS record')
  await tools.capture.save('parcels', response)
}
