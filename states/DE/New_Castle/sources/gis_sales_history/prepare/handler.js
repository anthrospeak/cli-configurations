const url = 'https://gis.nccde.org/agsserver/rest/services/BaseMaps/PropertySales/MapServer/find'
// Search every published residential sales layer in a single exact parcel request.
const query = (id) => ({
  searchText: [id],
  searchFields: ['PRCLID'],
  contains: ['false'],
  layers: ['0,1,2,3,4,5,6,7,8,9,10,11,12,13,14'],
  returnGeometry: ['true'],
  sr: ['4326'],
  f: ['json'],
})
function record(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.results) ||
    !data.results.length ||
    data.results.length >= 1000
  )
    throw Error('Missing or incomplete residential sales')
  for (const r of data.results) {
    const a = r.attributes
    if (
      r.foundFieldName !== 'PRCLID' ||
      r.value !== id ||
      a?.PRCLID !== id ||
      a.PARCELID !== id ||
      !Number.isInteger(r.layerId) ||
      r.layerId < 0 ||
      r.layerId > 14 ||
      !/^([0-9]{4}|1982-84) Residential Sales$/.test(r.layerName)
    )
      throw Error('Conflicting parcel or sales layer')
  }
  if (!data.results.some((r) => r.attributes.ADDRESS?.trim()))
    throw Error('No property address on residential sales')
  return data.results
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{10}$/.test(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a ten-digit parcel_id string is accepted')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (response.status !== 200) throw Error('New Castle GIS HTTP ' + response.status)
  record(response.json(), input.parcel_id)
  await tools.capture.save('record', response)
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
