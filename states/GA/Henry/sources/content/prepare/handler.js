async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (typeof id !== 'string' || !/^[A-Z0-9]{3}[A-Z0-9-][0-9]{8}$/.test(id) ||
      Object.keys(input).length !== 1 || Object.keys(params ?? {}).length)
    throw Error('Expected only a Henry County parcel_id string')
  const response = await tools.http.request({
    url: 'https://content.civicplus.com/api/assets/ga-henrycounty/c6bb7e03-7afa-47f0-b03e-4c5b2b2d5b44?cache=1800',
  })
  if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Expected Henry assessor sales PDF')
  // The report is countywide. Carry only the lookup key in its capture name.
  // Transform requires a matching parcel cell in the original PDF.
  await tools.capture.save('sales-' + id.toLowerCase(), response)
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
