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
export async function fetch({ input, params = {}, tools, ...extra }) {
  const id = selector(input, params, extra)
  const response = await tools.http.get(root + id + '.PDF')
  if (response.status !== 200 || String.fromCharCode(...response.body.slice(0, 5)) !== '%PDF-')
    throw Error('No public property record card for parcel')
  await tools.capture.save('card', response)
}
