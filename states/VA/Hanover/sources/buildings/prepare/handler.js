// Hanover County public CivQuest. Informational use only. No resale.
// Request only parcel facts, never party names, mailing fields or consideration.
const layers = {
  buildings: [
    34,
    'GPIN,PARCELID,BID,STORIES,EXTERIORWALL1,EXTERIORWALL2,FOUNDATION,ROOFCOVER,ROOFTYPE,HEATTYPE,CENTRALAIR,LIVINGAREA,YEARBUILT,FoundationConstruction,INTERIORWALL1,INTERIORFLOORCOVERING',
  ],
}
const valid = (id) =>
  typeof id === 'string' && /^\d{4}-\d{2}-\d{4}$/.test(id) && id !== '0000-00-0000'
function request(name, id) {
  const [layer, fields] = layers[name]
  const master = layer === 0
  return {
    method: 'GET',
    url:
      'https://maps.civ.quest/arcgis/rest/services/Hanover/Public/FeatureServer/' +
      layer +
      '/query',
    multiValueQueryString: {
      where: ["GPIN='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      ...(master ? { returnCentroid: ['true'], outSR: ['4326'] } : {}),
      resultRecordCount: [master ? '2' : '500'],
      f: ['json'],
    },
  }
}
function validRows(name, id, d) {
  if (!valid(id) || d?.error || d?.exceededTransferLimit || !Array.isArray(d?.features))
    return false
  const master = layers[name][0] === 0
  if (
    master ? d.features.length !== 1 || d.spatialReference?.wkid !== 4326 : d.features.length >= 500
  )
    return false
  const fields = layers[name][1].split(',')
  return d.features.every((f) => {
    const a = f?.attributes
    return (
      a?.GPIN === id &&
      (!master || a.GPIN_1 === id) &&
      typeof a.PARCELID === 'string' &&
      /^\d+$/.test(a.PARCELID) &&
      Object.keys(a).length === fields.length &&
      fields.every((k) => Object.hasOwn(a, k))
    )
  })
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_GPIN')
  const name = 'buildings'
  const response = await tools.http.request(request(name, id))
  if (response.status !== 200) throw Error('HANOVER_HTTP_ERROR')
  const data = response.json()
  if (!validRows(name, id, data)) throw Error('INVALID_HANOVER_ROWS')
  await tools.capture.save(name, response)
}
