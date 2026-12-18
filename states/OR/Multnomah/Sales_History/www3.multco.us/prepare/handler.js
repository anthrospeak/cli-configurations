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
export async function fetch({ input, params, tools }) {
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
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('DART HTTP ' + response.status)
  taxlot(response.json(), input.parcel_id)
  await tools.capture.save('taxlot', response)
}
