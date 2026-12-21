// The report title carries the authoritative APN. Verify it after decoding
// the PDF text in the offline transform, before emitting any facts.
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    Object.keys(params ?? {}).length ||
    typeof input.parcel_id !== 'string' ||
    !/^(?:\d{8}|\d{3}-\d{2}-\d{3})$/.test(input.parcel_id)
  )
    throw Error('Expected only parcel_id with a Santa Clara APN')
  const apn = input.parcel_id.replace(/-/g, '')
  if (apn === '00000000') throw Error('Invalid APN')
  const pdf = await tools.http.request({
    method: 'GET',
    url: 'https://www.sccassessor.org/apps/showPdfSearchResult.aspx',
    multiValueQueryString: { ApnValue: [apn], SType: ['rp'] },
  })
  if (pdf.status !== 200 || pdf.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing assessor PDF, HTTP ' + pdf.status)
  await tools.capture.save('assessment', pdf)
}
