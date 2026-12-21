// NH Department of Revenue Administration via NH GRANIT. Planning use only.
// The state key includes both the county and municipal codes. Keep PID verbatim.
const source = 'mosaic'
const url = 'https://nhgeodata.unh.edu/nhgeodata/rest/services/CAD/ParcelMosaic/MapServer/1/query'
const fields = 'NH_GIS_ID,PID,CountyId,TownID,Town,StreetAddress,SLU'
const key = 'NH_GIS_ID'
const valid = (id) =>
  typeof id === 'string' && /^06\d{4}-[A-Za-z0-9][A-Za-z0-9 ._\/-]{0,90}$/.test(id)
function select(id) {
  return {
    where: ["CountyId='6' AND NH_GIS_ID='" + id + "'"],
    outSR: ['4326'],
    returnGeometry: ['true'],
  }
}
function identity(a, id) {
  return (
    a.CountyId === '6' &&
    typeof a.TownID === 'string' &&
    /^\d{4}$/.test(a.TownID) &&
    typeof a.PID === 'string' &&
    id === '06' + a.TownID + '-' + a.PID
  )
}
function request(id, issued) {
  return {
    method: 'GET',
    url,
    multiValueQueryString: {
      ...select(id, issued),
      outFields: [fields],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(data, id, issued) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false
  const a = data.features[0]?.attributes
  return (
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join() &&
    identity(a, id, issued)
  )
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]]
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]))
    throw Error('INVALID_SELECTOR')

  if (!valid(id) || Object.keys(params ?? {}).length) throw Error('INVALID_INPUT')
  const res = await tools.http.request(request(id))
  if (res.status !== 200 || !exact(res.json(), id)) throw Error('INVALID_SOURCE_RESPONSE')
  await tools.capture.save(source, res)
}
