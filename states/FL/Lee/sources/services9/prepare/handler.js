const url =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
function where(id) {
  if (typeof id !== 'string' || !/^(?:0[1-9]|[12]\d|3[0-6])\d{4}[A-Z0-9]{11}$/.test(id))
    throw Error('Expected 17 character Lee STRAP')
  return "CO_NO=46 AND PARCEL_ID='" + id + "'"
}
function query(id) {
  return { where: [where(id)], outFields: ['*'], returnGeometry: ['false'], f: ['json'] }
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete Lee parcel')
  const r = data.features[0].attributes
  if (
    r.CO_NO !== 46 ||
    r.FILE_T !== 'R' ||
    r.PARCEL_ID !== id ||
    r.PARCELNO !== id ||
    (String(r.CENSUS_BK || '').trim() && !String(r.CENSUS_BK).startsWith('12071'))
  )
    throw Error('Wrong Lee County assessment record')
  return r
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is accepted')
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (reply.status !== 200) throw Error('Parcel query HTTP ' + reply.status)
  record(reply.json(), input.parcel_id)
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
