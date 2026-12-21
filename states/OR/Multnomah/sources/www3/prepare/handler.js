const url =
  'https://www3.multco.us/gisagspublic/rest/services/DART/Taxlots_Orion_Public/MapServer/0/query'
const idPattern = /^R[0-9]{6,9}$/
function taxlot(data, id) {
  if (
    !idPattern.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one complete DART tax lot')
  const f = data.features[0]
  if (f.attributes?.PROPID !== id || f.attributes.ACCOUNT_STATUS !== 'A')
    throw Error('Inactive or mismatched property account')
  return f
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    typeof input.parcel_id !== 'string' ||
    !idPattern.test(input.parcel_id)
  )
    throw Error('Only the DART parcel_id string is accepted')
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: ["PROPID='" + input.parcel_id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('DART HTTP ' + response.status)
  taxlot(response.json(), input.parcel_id)
  await tools.capture.save('taxlot', response)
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
