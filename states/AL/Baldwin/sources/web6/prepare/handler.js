const endpoint =
  'https://web6.kcsgis.com/kcsgis/rest/services/Baldwin/Baldwin_Public_ISV/MapServer/31/query'
function query(id) {
  return (
    endpoint +
    '?where=' +
    encodeURIComponent("PARCELID = '" + id + "'") +
    '&outFields=*&returnGeometry=false&f=json'
  )
}
function parcel(data, id) {
  const r = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !r ||
    r.PARCELID !== id ||
    r.PID?.replace(/[.-]/g, '') !== '05' + id ||
    (r.IsSeed != null && r.IsSeed !== 0)
  )
    throw Error('Expected one complete Baldwin parcel')
  return r
}
async function acquireParcel({ input, params = {}, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{16}$/.test(input.parcel_id) ||
    Object.keys(params).length
  )
    throw Error('Expected only a 16-digit parcel_id string')
  const response = await tools.http.get(query(input.parcel_id))
  if (response.status !== 200) throw Error('Baldwin GIS HTTP ' + response.status)
  parcel(response.json(), input.parcel_id)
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
