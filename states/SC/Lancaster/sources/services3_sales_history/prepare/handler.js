const url =
  'https://services3.arcgis.com/rJcpRneDUBgTeCT3/ArcGIS/rest/services/LC_Parcels/FeatureServer/0/query'

const validId = (id) =>
  typeof id === 'string' &&
  /^(?!0000-)\d{4}[A-Z]?-[A-Z0-9]{2}-\d{3}\.\d{2}$/.test(id)
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('Expected one Lancaster parcel in WGS84')
  const feature = data.features[0],
    p = feature.attributes
  if (p.PIN !== id || p.PIN2?.replace(/\s+/g, '') !== id.replace(/[-.]/g, ''))
    throw Error('Inconsistent Lancaster parcel identifiers')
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
    throw Error('Expected only parcel_id in full Lancaster PIN format')
  const id = input.parcel_id
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN='" + id + "'"],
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
