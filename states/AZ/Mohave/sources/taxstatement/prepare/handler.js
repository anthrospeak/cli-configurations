async function acquireParcel({ input, params, tools }) {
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
