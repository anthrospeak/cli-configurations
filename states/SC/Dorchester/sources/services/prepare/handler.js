const url =
  'https://services.arcgis.com/ehmkfEMN55hUsomR/arcgis/rest/services/Parcel_PUBLIC/FeatureServer/0/query'
const validId = (id) =>
  typeof id === 'string' &&
  /^(?!000-00-00-000)\d{3}-\d{2}-\d{2}-\d{3}\.\d{3}$/.test(id)
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('Expected one Dorchester parcel in WGS84')
  const feature = data.features[0]
  const p = feature.attributes
  const digits = id.replace(/\D/g, '')
  if (
    p.FULL_TMS !== id ||
    p.FULL_PARCE !== id ||
    p.PARCELNO !== digits ||
    p.TMS13 !== digits ||
    p.TMS_DEC !== id.replace(/-/g, '') ||
    p.TMS !== id.slice(0, -4) ||
    p.TMSSUB !== id.slice(-4)
  )
    throw Error('Inconsistent parcel identifiers')
  return feature
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    !validId(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id in full Dorchester TMS format')
  const id = input.parcel_id
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["FULL_TMS='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Parcel service HTTP ' + reply.status)
  parcel(reply.json(), id)
  await tools.capture.save('parcel', reply)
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
