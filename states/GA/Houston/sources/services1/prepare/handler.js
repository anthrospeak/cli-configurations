const url = 'https://services1.arcgis.com/Ug5xGQbHsD8zuZzM/arcgis/rest/services/HoustonCoParcels_withOwner/FeatureServer/0/query'
const valid = (id) => typeof id === 'string' && /^(?!000000    000000$)[A-Z0-9]{6}    \d{6}$/.test(id)
const query = (id) => ({
  where: ["PARCEL_NO='" + id + "'"], outFields: ['*'], outSR: ['4326'], returnGeometry: ['true'], f: ['json'],
})
function parcel(data, id) {
  const row = data.features?.[0], a = row?.attributes
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      data.spatialReference?.wkid !== 4326 || a?.PARCEL_NO !== id || a.STATE !== 'GA' ||
      typeof a.ADDRESS !== 'string' || !/^[1-9]\d*[A-Z]? [A-Z0-9]/i.test(a.ADDRESS) ||
      !a.ParcelCity?.trim() || !/^31\d{3}$/.test(a.ZIP_CODE))
    throw Error('Missing or conflicting Houston County parcel or site')
  const rings = row.geometry?.rings
  if (rings?.length !== 1 || rings[0].length < 4 ||
      rings[0].some(([x,y]) => !(x >= -83.86 && x <= -83.48 && y >= 32.28 && y <= 32.70)) ||
      rings[0][0].join() !== rings[0].at(-1).join())
    throw Error('Expected a single closed Houston parcel boundary')
  return { a, ring: rings[0] }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Expected only the published fixed-width Houston parcel_id string')
  const reply = await tools.http.request({url, method: 'GET', multiValueQueryString: query(id)})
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
