// The Paulding Board of Assessors' 2026 digest links these two annual tables.
const reports = [
  {
    year: 2025,
    pages: 193,
    url: 'https://www.paulding.gov/DocumentCenter/View/18832/2025-Paulding-Sales',
  },
  {
    year: 2024,
    pages: 194,
    url: 'https://www.paulding.gov/DocumentCenter/View/14732/2024-Paulding-Sales',
  },
]
export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !/^[1-9]\d{0,8}$/.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Supply only parcel_id as a Paulding account number string')
  for (const { year, url } of reports) {
    const response = await tools.http.request({ url, method: 'GET' })
    if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-')
      throw Error('Missing Paulding digest report ' + year + ' HTTP ' + response.status)
    // The account is a lookup key only. Transform requires exact ACCOUNT cells
    // in the complete, unmodified publications before emitting any facts.
    await tools.capture.save('digest-' + year + '-' + id, response)
  }
}
