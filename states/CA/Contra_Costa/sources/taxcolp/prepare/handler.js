async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{9}$/.test(input.parcel_id) ||
    input.parcel_id === '000000000' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only a nine-digit Contra Costa APN')
  const id = input.parcel_id
  const reply = await tools.http.request({
    url: 'https://taxcolp.cccttc.us/PTS_TaxbillsPdfCY',
    method: 'GET',
    multiValueQueryString: { APN: [id] },
  })
  if (
    reply.status !== 200 ||
    reply.type !== 'application/pdf' ||
    reply.body.subarray(0, 5).toString() !== '%PDF-'
  )
    throw Error('Missing secured tax bill')
  // The returned APN is in the compressed PDF text. Verify it in the offline transform.
  await tools.capture.save('bill', reply)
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
