function selector(input, params, extra) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?!0{16})\d{16}$/.test(input.parcel_id) ||
    Object.keys(params).length ||
    Object.keys(extra).length
  )
    throw Error('Expected only a 16-digit parcel_id string')
  return input.parcel_id
}
const url = 'https://gis.limestonecounty-al.gov/arcgis/rest/services/Limestone_Public_ISV_ReMap/MapServer/103/query'
const query = (id) => ({
  where: ["PID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function parcel(data, id) {
  const feature = data.features?.[0],
    r = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !r ||
    r.PID !== id ||
    typeof r.ParcelNo !== 'string' ||
    r.ParcelNo.trim() !== id.replace(/^(..)(..)(..)(.)(...)(...)(...)$/, '$1 $2 $3 $4 $5 $6.$7')
  )
    throw Error('Expected one exact Limestone parcel')
  if (
    r.RetiredByRecord ||
    !/^[1-9]\d*[A-Z]? +\S/.test(r.PropertyAddr1?.trim() || '') ||
    (r.PropertyState?.trim() && r.PropertyState.trim() !== 'AL')
  )
    throw Error('Missing Alabama situs')
  return feature
}
async function acquireParcel({ input, params = {}, tools, ...extra }) {
  const id = selector(input, params, extra)
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (response.status !== 200) throw Error('Parcel query HTTP ' + response.status)
  parcel(response.json(), id)
  await tools.capture.save('parcel', response)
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
