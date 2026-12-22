const endpoint =
  'https://map.stclairco.com/arcgis/rest/services/PublicParcelViewerStPln/MapServer/57/query'
const identifier = /^(?!0{16})\d{16}(?:AB)?$/
function query(id) {
  return {
    where: ["PARCELID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  const feature = data.features?.[0],
    r = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    r?.PARCELID !== id ||
    typeof r.PARCEL_SI !== 'string' ||
    r.PARCEL_SI.trim() !== id.slice(16) ||
    !Number.isSafeInteger(r.PPIN) ||
    r.PPIN <= 0
  )
    throw Error('Expected one exact St. Clair parcel')
  if (typeof r.STREET_ADD !== 'string' || !/^[1-9]\d*[A-Z]?\s+\S/i.test(r.STREET_ADD.trim()))
    throw Error('Missing numbered property street')
  return feature
}

async function acquireParcel({ input, tools, params = {}, ...extra }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !identifier.test(input.parcel_id) ||
    Object.keys(params).length ||
    Object.keys(extra).length
  )
    throw Error('Expected only parcel_id as 16 digits with optional AB suffix')
  const id = input.parcel_id
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (response.status !== 200) throw Error('Parcel viewer HTTP ' + response.status)
  parcel(response.json(), id)
  await tools.capture.save('parcel', response)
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
