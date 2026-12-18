export async function fetch({ input, params, tools }) {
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
