// Savannah Area GIS, Chatham County historical parcel digests. In 2019
// SAGIS switched from a hyphenated PIN to the compact map/block/lot form.
const endpoint =
  'https://pub.sagis.org/arcgis/rest/services/OpenData/Parcels/MapServer/find'
const validPin = (id) =>
  typeof id === 'string' && /^[1-9]\d{4}[ A-Z0-9]\d{5}[A-Z0-9]{0,4}$/.test(id)
const legacyPin = (id) =>
  [id[0], id.slice(1, 6), id.slice(6, 8), id.slice(8)].join('-')
function query(id, archive) {
  const layers = archive
    ? Array.from({ length: 21 }, (_, i) => i)
    : [21, 22, 23, 24, 25, 26, 27]
  return {
    searchText: [archive ? legacyPin(id) : id],
    searchFields: ['PIN'],
    contains: ['false'],
    layers: [layers.join(',')],
    returnGeometry: [String(!archive)],
    sr: ['4326'],
    geometryPrecision: ['7'],
    f: ['json'],
  }
}
function records(data, id, archive) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.results))
    throw Error('Incomplete SAGIS parcel search')
  const pin = archive ? legacyPin(id) : id
  for (const row of data.results) {
    const i = row.layerId,
      expected = (i < 18 ? 'Historic Parcels ' : 'Parcel Digest ') + (1998 + i)
    if (
      !Number.isInteger(i) ||
      i < 0 ||
      i > 27 ||
      i < 21 !== archive ||
      row.layerName !== expected ||
      row.foundFieldName !== 'PIN' ||
      row.value !== pin ||
      row.attributes?.PIN !== pin ||
      (row.attributes.PIN_Legacy &&
        row.attributes.PIN_Legacy !== 'Null' &&
        row.attributes.PIN_Legacy !== legacyPin(id))
    )
      throw Error('Unexpected digest layer or parcel identifier')
  }
  if (!archive && data.results.filter((x) => x.layerId === 27).length !== 1)
    throw Error('Expected one current Chatham parcel')
  return data.results
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !validPin(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Use only a Chatham parcel_id string')
  for (const archive of [false, true]) {
    const reply = await tools.http.request({
      url: endpoint,
      method: 'GET',
      multiValueQueryString: query(id, archive),
    })
    if (reply.status !== 200) throw Error('SAGIS digest HTTP ' + reply.status)
    records(reply.json(), id, archive)
    await tools.capture.save(archive ? 'archive' : 'digest', reply)
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
