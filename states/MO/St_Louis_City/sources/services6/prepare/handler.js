const url =
  'https://services6.arcgis.com/HZXbCkpCSqbGd0vK/arcgis/rest/services/Parcels/FeatureServer/0/query'
const field = 'HANDLE'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function one(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !data.features[0]?.attributes
  )
    throw Error('Expected exactly one complete City of St. Louis feature')
  return data.features[0].attributes
}
function checkId(id) {
  if (typeof id !== 'string' || !/^\d{11}$/.test(id) || /^0+$/.test(id))
    throw Error('Invalid city parcel identifier')
  return id
}

function query(id) {
  return {
    where: [field + "='" + checkId(id) + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    returnCentroid: ['true'],
    f: ['json'],
  }
}
function select(data, id) {
  const a = one(data)
  if (a[field] !== checkId(id) || !clean(a.SITEADDR))
    throw Error('City parcel identifier or situs mismatch')
  return a
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id is accepted')
  async function get(key, multiValueQueryString, check) {
    const r = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString,
    })
    if (r.status !== 200) throw Error('City GIS HTTP ' + r.status)
    const result = check(r.json())
    await tools.capture.save(key, r)
    return result
  }
  const id = input.parcel_id
  const a = await get('source', query(id), (d) => select(d, id))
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
