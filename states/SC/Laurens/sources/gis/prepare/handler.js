const validId = (id) =>
  typeof id === 'string' && /^(?!000-)\d{3}-[A-Z0-9]{2}-[A-Z0-9]{2}-\d{3}(?:\.\d{3})?$/.test(id)
const url =
  'https://www.laurenscountygis.org/arcgis/rest/services/Pebble/TaxParcel/MapServer/5/query'
const fields = ['TMS', 'Property_Address', 'Acres', 'Sale_Date', 'Deed_Book', 'Deed_Page']
const query = (id) => ({
  where: ["TMS='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['false'],
  f: ['json'],
})
function parcel(data, id) {
  const a = data?.features?.[0]?.attributes
  if (
    !Array.isArray(data?.features) ||
    data.features.length !== 1 ||
    data.error ||
    data.exceededTransferLimit ||
    a?.TMS !== id ||
    Object.keys(a).length !== fields.length ||
    !fields.every((k) => a[k] === null || typeof a[k] === 'string')
  )
    return null
  return a
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier
  if (!validId(id) || Object.keys(input).length !== 1 || Object.keys(params || {}).length)
    throw Error('Expected one Laurens map number as text')
  const r = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) })
  if (r.status !== 200 || !parcel(r.json(), id))
    throw Error('Expected a single complete matching GIS parcel')
  await tools.capture.save('parcel', r)
}
