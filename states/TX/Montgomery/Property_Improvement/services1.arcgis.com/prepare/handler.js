const gis =
  'https://services1.arcgis.com/PRoAPGnMSUqvTrzq/arcgis/rest/services/Tax_Parcel_view/FeatureServer/0/query'

export async function fetch({ input, tools }) {
  const query = input.multiValueQueryString
  const where = (typeof query === 'string' ? JSON.parse(query) : query)?.where?.[0]
  const seed = where == null ? null : /^pid\s*=\s*(\d+)$/i.exec(where)?.[1]
  const ids = [input.parcel_id, input.parcel?.parcel_identifier, input.source_identifier, seed]
    .filter((x) => x != null)
    .map((x) => String(x).trim())
  const id = ids[0]
  if (
    !/^\d+$/.test(id) ||
    ids.some((x) => x !== id) ||
    (where != null && !seed) ||
    (input.county && !/^Montgomery(?: County)?$/i.test(input.county))
  )
    throw Error('Missing or conflicting Montgomery parcel ID')
  const feature = await tools.http.get(
    gis + '?where=pid%3D' + id + '&outFields=*&returnGeometry=false&f=json',
  )
  if (feature.status !== 200) throw Error('GIS HTTP ' + feature.status)
  const layer = feature.json()
  if (
    layer.exceededTransferLimit ||
    layer.features?.length !== 1 ||
    String(layer.features[0].attributes.pid) !== id
  )
    throw Error('Expected one matching GIS parcel')
  await tools.capture.save('gis', feature)
}
