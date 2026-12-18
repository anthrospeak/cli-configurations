const url = 'https://maps.lex-co.com/agstserver/rest/services/Property/MapServer/4/query'
const validId = (id) =>
  typeof id === 'string' && /^\d{6}-\d{2}-\d{3}$/.test(id) && id !== '000000-00-000'
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected exactly one complete Lexington parcel')
  const feature = data.features[0]
  const p = feature.attributes
  if (p?.TMS !== id || p.TMS_No_Dash !== id.replace(/-/g, '') || p.Restricted)
    throw Error('Parcel identity mismatch or restricted parcel')
  return feature
}

export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !validId(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected parcel_id only, as a dashed Lexington TMS')
  const id = input.parcel_id
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: ["TMS='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Lexington GIS HTTP ' + response.status)
  parcel(response.json(), id)
  await tools.capture.save('parcel', response)
}
