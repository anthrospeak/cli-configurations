function selector(input, params, extra) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?!0{16})\d{16}$/.test(input.parcel_id) ||
    Object.keys(params).length ||
    Object.keys(extra).length
  )
    throw Error('Expected only a 16-digit parcel_id string')
  return input.parcel_id
}
// Parcel viewer's published 2025 property record card series.
const root = 'https://isv.kcsgis.com/isvreports/al.montgomery2025/'
async function acquireParcel({ input, params = {}, tools, ...extra }) {
  const id = selector(input, params, extra)
  const response = await tools.http.get(root + id + '.PDF')
  if (response.status !== 200 || String.fromCharCode(...response.body.slice(0, 5)) !== '%PDF-')
    throw Error('No public property record card for parcel')
  await tools.capture.save('card', response)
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
