// City of Virginia Beach. Project only situs, property, valuation or deed evidence.
// The city requires a disclaimer on applications displaying modified Property Sales
// data. See https://www.arcgis.com/home/item.html?id=948bc15e637c4bd6a65fb94ae633e052
const layers = {
  sites: [
    'Residential_Address_Points_w_Housing_Structure',
    'GPIN,STR_NUM,STR_NAME,STR_TYPE,STR_DIR,STR_UNIT,ZIP_CODE,ZIP_EXT,PROP_ADDRESS,IS_PRIMARY,LAND_USE,ZONING,YEAR_BUILT,LEGAL_DESCR,LOT_NUMBER,LATITUDE,LONGITUDE,LAND_VALUE,IMPROVEMENT_VALUE,TOTAL_VALUE',
    2,
  ],
}
const valid = (id) => typeof id === 'string' && /^\d{14}$/.test(id) && !/^0+$/.test(id)
function request(name, id) {
  const [service, fields, limit] = layers[name]
  return {
    method: 'GET',
    url:
      'https://services2.arcgis.com/CyVvlIiUfRBmMQuu/arcgis/rest/services/' +
      service +
      '/FeatureServer/0/query',
    multiValueQueryString: {
      where: ["GPIN='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: [String(limit)],
      f: ['json'],
    },
  }
}
function validRows(name, id, d) {
  const fields = layers[name][1].split(',')
  return (
    valid(id) &&
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length < layers[name][2] &&
    (name !== 'sites' || d.features.length === 1) &&
    d.features.every(
      (f) =>
        f?.attributes?.GPIN === id &&
        Object.keys(f.attributes).length === fields.length &&
        fields.every((k) => Object.hasOwn(f.attributes, k)),
    )
  )
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_GPIN')
  const name = 'sites'
  const response = await tools.http.request(request(name, id))
  if (response.status !== 200) throw Error('GIS_HTTP_ERROR')
  const data = response.json()
  if (!validRows(name, id, data)) throw Error('INVALID_GIS_ROWS')
  await tools.capture.save(name, response)
}
