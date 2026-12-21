const url = 'https://gis.kentcountyde.gov/server/rest/services/Parcels/Parcels/FeatureServer/0/query'
const parcel = /^[0-9]-\d{2}-\d{5}-\d{2}-\d{4}-\d{5}$/
function record(data) {
  const f = data.features?.[0],
    a = f?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !parcel.test(a?.Name) ||
    !/[1-9]/.test(a.Name) ||
    a.CAMA !== a.Name.replace(/-/g, '').slice(0, 17) ||
    typeof a.LOCATION !== 'string'
  )
    throw Error('Missing, ambiguous or conflicting Kent parcel')
  return a
}
function query(id) {
  if (!parcel.test(id)) throw Error('Invalid Kent GIS PIN')
  return {
    where: ["Name='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length ||
    typeof input.parcel_id !== 'string'
  )
    throw Error('Expected parcel_id only')
  const id = input.parcel_id
  const r = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (r.status !== 200 || record(r.json()).Name !== id) throw Error('Kent parcel not returned')
  await tools.capture.save('record', r)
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
