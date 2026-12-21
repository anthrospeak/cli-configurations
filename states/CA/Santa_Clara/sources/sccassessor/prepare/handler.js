// The report title carries the authoritative APN. Verify it after decoding
// the PDF text in the offline transform, before emitting any facts.
async function acquireParcel({ input, params, tools }) {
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
