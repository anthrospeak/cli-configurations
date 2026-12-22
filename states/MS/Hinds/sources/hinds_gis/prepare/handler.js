// Hinds County parcel polygons joined to assessment records. Both
// formatted parcel keys must agree exactly. Never select owner fields.
const fields = [
  'PARCEL_F',
  'parcel_f_1',
  'loc_num',
  'loc_ns',
  'loc_alpha',
  'loc_apt',
  'bm_year',
  'acres_gis',
  'tv_land',
  'tv_imp',
  'ass_land',
  'ass_imp',
  'sales_date',
]
const pin = (id) =>
  typeof id === 'string' &&
  id.length <= 64 &&
  /^[0-9]+(?:-[0-9A-Z]+)+$/.test(id)
function request(id) {
  return {
    url: 'https://services3.arcgis.com/vv3YkTdKe8qzmf0Z/arcgis/rest/services/Hinds_Service/FeatureServer/1/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PARCEL_F='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(d, id) {
  const a = d?.features?.[0]?.attributes
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    a?.PARCEL_F === id &&
    a.parcel_f_1 === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]]
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !pin(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR')
  const result = await tools.http.request(request(id))
  if (result.status !== 200 || !exact(result.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE')
  await tools.capture.save('parcel', result)
}
