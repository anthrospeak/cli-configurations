const url =
  'https://maps.spartanburgcounty.org/server/rest/services/GIS/CAMA_Parcels/FeatureServer/0/query'
async function acquireParcel({ input, params, tools, ...extra }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !/^[1-9]-[0-9A-Z]{2}-[0-9A-Z]{2}-\d{3}\.\d{2}$/.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    Object.keys(extra).length
  )
    throw Error('Only a Spartanburg map number in parcel_id is supported')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["MAPNUMBER='" + id + "'"],
      outFields: ['*'],
      outSR: ['4326'],
      returnGeometry: ['true'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('CAMA unavailable')
  const data = response.json()
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.features[0].attributes?.MAPNUMBER !== id
  )
    throw Error('Missing, ambiguous or conflicting Spartanburg parcel')
  await tools.capture.save('cama', response)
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
