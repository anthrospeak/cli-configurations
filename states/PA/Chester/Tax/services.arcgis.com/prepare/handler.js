// County of Chester, PA, Parcels (CC BY-NC-SA 3.0).
// https://www.arcgis.com/home/item.html?id=743f6f125f1e41589c0c9841d65a0ade
const url =
  'https://services.arcgis.com/G4S1dGvn7PIgYd6Y/arcgis/rest/services/Parcels_owners/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function query(id) {
  if (typeof id !== 'string' || id.length > 15 || !/^\d{1,2}-[0-9A-Z]+(?:[.-][0-9A-Z]+)+$/.test(id))
    throw Error('Expected Chester UPI as text')
  return {
    where: ["UPI='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one complete parcel')
  const feature = data.features[0],
    r = feature.attributes
  if (
    !r ||
    typeof r.UPI !== 'string' ||
    Number(r.UPI.split('-')[0]) !== r.MUNI ||
    !r.MUNI ||
    r.POLY_PER_PARCEL > 1 ||
    ![1000, 1011, 1033].includes(r.CODE)
  )
    throw Error('Ambiguous parcel or district')
  if (
    r.AD_ROLE !== 1 ||
    !Number.isSafeInteger(r.ST_NUM) ||
    r.ST_NUM < 1 ||
    !upper(r.ST_NAME) ||
    !upper(r.LOC_ADDRESS)
  )
    throw Error('Missing primary situs')
  return feature
}

export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id accepted')
  async function get(multiValueQueryString) {
    const result = await tools.http.request({ method: 'GET', url, multiValueQueryString })
    if (result.status !== 200) throw Error('Chester GIS HTTP ' + result.status)
    return result
  }
  const reply = await get(query(input.parcel_id))
  const { attributes: r } = parcel(reply.json())
  if (r.UPI !== input.parcel_id) throw Error('Wrong UPI')
  await tools.capture.save('parcel', reply)
}
