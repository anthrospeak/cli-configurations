export async function fetch({ input, params, tools }) {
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
