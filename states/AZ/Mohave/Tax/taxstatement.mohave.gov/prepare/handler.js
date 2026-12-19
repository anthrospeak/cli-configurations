export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    typeof input.parcel_id !== 'string' ||
    !/^(?:\d{8}|\d{3}-\d{2}-\d{3})[A-Z]?$/.test(input.parcel_id)
  )
    throw Error('Expected only a Mohave parcel_id')
  const pin = input.parcel_id.replace(/-/g, '')
  const reply = await tools.http.get('https://taxstatement.mohave.gov/2026/' + pin)
  if (
    reply.status !== 200 ||
    reply.type !== 'application/pdf' ||
    String.fromCharCode(...reply.body.slice(0, 5)) !== '%PDF-'
  )
    throw Error('Missing 2026 statement, HTTP ' + reply.status)
  await tools.capture.save('statement', reply)
}
