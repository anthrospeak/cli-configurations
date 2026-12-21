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
const points = ['AddressPoints/FeatureServer/4', 'ParcelNum',
  'ParcelNum,Label,AddNUM,HNS,PRD,RD,STS,POD,Bldg,Flr,UnitNum,Apt,State,City,ZIP,ZIP4']
const layers = { parcels, points }
const clean = value => typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, ' ') : ''
function sameRequest(actual, expected) {
  const q = actual?.multiValueQueryString
  const wanted = expected.multiValueQueryString
  return actual?.method === 'GET' && actual.url === expected.url && Object.keys(actual).length === 3 &&
    q && Object.keys(q).length === Object.keys(wanted).length &&
    Object.keys(wanted).every(k => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === wanted[k][0])
}
function sameSite(a, b) {
  return a.PARCELNUM === b.ParcelNum && !!clean(a.SITUS_Address) &&
    clean(a.SITUS_Address) === clean(b.Label)
}

// A one-to-one join. Never choose a point by proximity or silently drop duplicate APNs.
export async function assemble({ sources, tools, emit }) {
  const sites = new Map()
  for (const [name, layer] of Object.entries(layers)) {
    for (const item of sources[name]) {
      const id = item.key
      const [capture] = item.captures
      if (!valid(id) || (item.request_identifier != null && item.request_identifier !== id) ||
          (item.parcel != null && item.parcel.parcel_identifier !== id) ||
          item.captures.length !== 1 || capture?.name !== name ||
          !sameRequest(capture.request, request(layer, id))) throw Error('INVALID_SOURCE_IDENTITY')
      const row = single(JSON.parse(tools.readText(capture)), layer, id)
      const pair = sites.get(id) ?? {}
      if (!row || pair[name]) throw Error('INVALID_OR_DUPLICATE_SOURCE')
      pair[name] = { row, capture }
      sites.set(id, pair)
    }
  }
  for (const pair of sites.values()) {
    if (!pair.parcels || !pair.points || !sameSite(pair.parcels.row, pair.points.row))
      throw Error('UNMATCHED_PARCEL_OR_SITUS')
  }
  for (const [id, pair] of sites) {
    await emit({
      record_key: id, parcel: { parcel_identifier: id },
      captures: Object.keys(layers).map(name => ({ name, from: pair[name].capture })),
    })
  }
}
