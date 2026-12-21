const endpoint =
  'https://apps.alamance-nc.com/arcgis/rest/services/Tax/AlamanceParcels/MapServer/0/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete Alamance parcel')
  const p = data.features[0].attributes
  if (
    p.GPIN !== id ||
    p.AKGPAR?.trim() !== id ||
    !/^[1-9]\d{5}$/.test(p.PIN) ||
    p.AKPAR_?.trim() !== p.PIN ||
    !p.CAKPSAD?.trim() ||
    !(p.AKPST_ > 0)
  )
    throw Error('Missing situs or conflicting parcel identifiers')
  return p
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof id !== 'string' ||
    !/^(?!0{10})\d{10}$/.test(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id as a ten-digit GPIN')
  const result = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: {
      where: ["GPIN='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (result.status !== 200)
    throw Error('Alamance parcel HTTP ' + result.status)
  parcel(result.json(), id)
  await tools.capture.save('parcel', result)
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
