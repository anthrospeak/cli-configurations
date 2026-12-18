const service =
  'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Property_and_Land_WebMercator/FeatureServer/'
const ssl = /^[A-Z0-9 ]{8}\d{4}$/
function parcel(body, id, allowEmpty = false) {
  if (
    !ssl.test(id) ||
    !/[1-9]/.test(id) ||
    body.error ||
    body.exceededTransferLimit ||
    !Array.isArray(body.features) ||
    body.features.length > 1
  )
    throw Error('Invalid or ambiguous DC lot')
  if (!body.features.length && allowEmpty) return null
  const row = body.features[0]?.attributes
  if (
    !row ||
    row.SSL !== id ||
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID <= 0 ||
    (row.DELCODE && row.DELCODE !== 'N')
  )
    throw Error('Missing, inactive or conflicting parcel')
  return row
}

export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    typeof input.parcel_id !== 'string' ||
    !ssl.test(input.parcel_id) ||
    !/[1-9]/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only a fixed-width DC parcel_id (SSL)')
  const id = input.parcel_id
  async function request(path, query) {
    const r = await tools.http.request({
      method: 'GET',
      url: service + path,
      multiValueQueryString: { f: ['json'], returnGeometry: ['false'], outFields: ['*'], ...query },
    })
    if (r.status !== 200) throw Error('District lot HTTP ' + r.status)
    return r
  }
  const lookup = (layer) => request(layer + '/query', { where: ["SSL='" + id + "'"] })

  const response = await lookup(53)
  parcel(response.json(), id)
  await tools.capture.save('roll', response)
}
