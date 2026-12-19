const url =
  'https://wcgisweb.washoecounty.us/arcgis/rest/services/Assessor/Assessor_GSACAMA/MapServer/37/query'
const parcelQuery = (id) => ({
  where: ["APN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function parcel(body) {
  if (body.error || body.exceededTransferLimit || body.features?.length !== 1)
    throw Error('Expected a single Washoe parcel')
  const a = body.features[0].attributes
  const id = String(a.APN)
  if (
    !/^[1-9]\d{0,7}$/.test(id) ||
    a.STRAP !== id.padStart(8, '0') ||
    !/^\d{3}-\d{3}-\d{2}$/.test(a.PIN) ||
    a.PIN.replaceAll('-', '') !== a.STRAP
  )
    throw Error('Conflicting APN, PIN or STRAP')
  if (a.CONF_FLG !== 0 || a.ParcelStatus?.trim() !== 'A') throw Error('Restricted or inactive parcel')
  return a
}

export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    typeof input.parcel_id !== 'string' ||
    !/^([0-9]{1,8}|\d{3}-\d{3}-\d{2})$/.test(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a Washoe parcel_id string is accepted')
  const id = input.parcel_id.replaceAll('-', '').replace(/^0+/, '')
  if (!id) throw Error('Invalid parcel number')
  async function get(multiValueQueryString) {
    const res = await tools.http.request({ url, method: 'GET', multiValueQueryString })
    if (res.status !== 200) throw Error('Washoe GIS HTTP ' + res.status)
    return res
  }
  const response = await get(parcelQuery(id))
  const a = parcel(response.json())
  if (String(a.APN) !== id) throw Error('Different parcel returned')
  await tools.capture.save('parcel', response)
}
