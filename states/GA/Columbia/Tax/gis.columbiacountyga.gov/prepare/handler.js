// Columbia County GIS. Layer 1054 is the address detail for the requested
// parcel. ParcelFacilityID also identifies the parcel on the assessor map.
const root = 'https://gis.columbiacountyga.gov/host/rest/services/'
const maps = root + 'MapsOnline/QueryLayers_View/MapServer/'
const mainURL = root + 'Applications/iasParcelsWM/MapServer/1003/query'
const key = 'ParcelNum'
function requests(id) {
  if (typeof id !== 'string' || !/^(?=.*[1-9])[A-Z0-9]\d{2}[ A-Z]\d{3}[A-Z0-9]{0,4}$/.test(id))
    throw Error('Expected Columbia parcel ID with original spacing')
  const get = (url, field, polygon) => ({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [field + "='" + id + "'"],
      outFields: ['*'],
      returnGeometry: [String(polygon)],
      ...(polygon ? { outSR: ['4326'] } : {}),
      f: ['json'],
    },
  })
  return { records: get(mainURL, key, false), site: get(maps + '1054/query', 'PARCELGIS', false) }
}
function rows(body, field, id) {
  if (
    body?.error ||
    body?.exceededTransferLimit ||
    !Array.isArray(body?.features) ||
    !body.features.length
  )
    throw Error('Missing or incomplete ' + field + ' records')
  const seen = new Set()
  return body.features.map(({ attributes: r }) => {
    if (
      r?.[field] !== id ||
      !Number.isSafeInteger(r.OBJECTID) ||
      r.OBJECTID <= 0 ||
      seen.has(r.OBJECTID)
    )
      throw Error('Conflicting ' + field + ' record')
    seen.add(r.OBJECTID)
    return r
  })
}
function primary(points) {
  const matches = points.filter((p) => p.ISPRIMARY === 'YES')
  if (
    matches.length !== 1 ||
    matches[0].STATUS !== 'A' ||
    points.some((p) => !['YES', 'NO'].includes(p.ISPRIMARY))
  )
    throw Error('Expected one active primary address')
  return matches[0]
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Supply only parcel_id')
  const id = input.parcel_id,
    plan = requests(id)
  async function load(name, field) {
    const response = await tools.http.request(plan[name])
    if (response.status !== 200) throw Error('GIS HTTP ' + response.status)
    const data = rows(response.json(), field, id)
    await tools.capture.save(name, response)
    return data
  }
  const data = await load('records', key)
  const site = primary(await load('site', 'PARCELGIS'))
  if (
    data.length !== 1 ||
    !/^PIN[0-9]+$/.test(data[0].ParcelFacilityID) ||
    site.PARCELFACILITYID !== data[0].ParcelFacilityID
  )
    throw Error('Mismatched assessor parcel and primary address')
}
