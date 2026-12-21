const layer = 'https://gis.yuba.org/arcgis/rest/services/Public/Parcels_Public/MapServer/0/query'
const apn = /^(?!0{12}$)\d{12}$/

function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1)
    throw Error('Expected one complete Yuba parcel')
  const feature = data.features[0]
  const a = feature?.attributes
  if (a?.APN !== id || (a.FeeParcel?.trim() && a.FeeParcel.trim() !== id) ||
      (a.BKPG && a.BKPG.trim() !== id.slice(0, 6)) || (a.PARCEL && a.PARCEL.trim() !== id.slice(6, 9)))
    throw Error('Conflicting parcel identifiers')
  return feature
}

async function acquireParcel({ input, params = {}, tools }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params).length ||
      typeof input.parcel_id !== 'string' || !apn.test(input.parcel_id))
    throw Error('Expected only a 12-digit Yuba parcel_id string')
  const id = input.parcel_id
  const reply = await tools.http.request({
    url: layer, method: 'GET',
    multiValueQueryString: {
      where: ["APN='" + id + "'"], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Parcel service HTTP ' + reply.status)
  parcel(reply.json(), id)
  await tools.capture.save('source', reply)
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
