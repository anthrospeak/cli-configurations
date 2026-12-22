// Hampton permits public searches by land record serial number (IT-036).
// Do not project owner, mailing, grantor or unallocated consideration fields.
const layers = {
  master: [
    'Layers/MapServer/5',
    'LRSNum,LRSN,PIN,AppStat,LocAddr,LocCity,LocState,LocZip,PCDesc,ZoneDesc,Legal1,Legal2,Legal3,LegalAc',
  ],
}
const valid = (id) =>
  typeof id === 'string' && /^[0-9]{1,10}$/.test(id) && !/^0+$/.test(id) && Number(id) <= 2147483647
function request(name, id) {
  const [path, fields] = layers[name]
  const key = fields.split(',')[0]
  const site = name === 'sites'
  return {
    method: 'GET',
    url: 'https://webgis3.hampton.gov/server/rest/services/' + path + '/query',
    multiValueQueryString: {
      where: [key === 'lrsn' ? 'lrsn=' + id : key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(site)],
      ...(site ? { outSR: ['4326'] } : {}),
      resultRecordCount: [site || name === 'master' ? '2' : '500'],
      f: ['json'],
    },
  }
}
function validRows(name, id, d) {
  if (!valid(id) || d?.error || d?.exceededTransferLimit || !Array.isArray(d?.features))
    return false
  const single = name === 'master' || name === 'sites'
  if (single ? d.features.length !== 1 : d.features.length >= 500) return false
  if (
    name === 'sites' &&
    (d.geometryType !== 'esriGeometryPoint' || d.spatialReference?.wkid !== 4326)
  )
    return false
  const fields = layers[name][1].split(',')
  return d.features.every((f) => {
    const a = f?.attributes
    if (!a || Object.keys(a).length !== fields.length || !fields.every((k) => Object.hasOwn(a, k)))
      return false
    if (fields[0] === 'lrsn') return a.lrsn === Number(id)
    if (fields[0] === 'GISLRSN') return a.GISLRSN === id
    return (
      a.LRSNum === id && a.LRSN === Number(id) && typeof a.PIN === 'string' && a.PIN.trim() !== ''
    )
  })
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
    throw Error('INVALID_LRSN')
  const name = 'master'
  const response = await tools.http.request(request(name, id))
  if (response.status !== 200) throw Error('HAMPTON_HTTP_ERROR')
  const data = response.json()
  if (!validRows(name, id, data)) throw Error('INVALID_HAMPTON_ROWS')
  await tools.capture.save(name, response)
}
