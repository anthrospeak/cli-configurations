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
async function acquireParcel({ input, params, tools }) {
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
