async function acquireParcel({ input, params = {}, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[A-Z0-9]{3,5} +[A-Z0-9]{3,6}$/.test(input.parcel_id) ||
    Object.keys(params).length
  )
    throw Error('Expected only the original string parcel_id')
  const id = input.parcel_id

  const response = await tools.http.request({
    method: 'GET',
    url: 'https://geo.forsythco.com/gis/rest/services/Public/Tax_Parcel/FeatureServer/0/query',
    multiValueQueryString: {
      where: ["PARCELID='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['false'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Parcel HTTP ' + response.status)
  const data = response.json()
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.features[0].attributes?.PARCELID !== id
  )
    throw Error('Missing or ambiguous tax parcel')
  await tools.capture.save('gis', response)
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
