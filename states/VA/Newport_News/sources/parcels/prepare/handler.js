// City of Newport News GeoHub, Parcels and Address Points. Request no
// owner, correspondence, taxpayer link or unallocated price fields.
const layers = {
  parcels: [
    'Parcel',
    'PARCELID,SITEADDRESS,PRPRTYDSCRP,SUBDIVDSCRP,ZONE,USEDSCRP,CLASSDSCRP,RESYRBLT,RESSTRTYP,FLOORCOUNT,LIVUNIT,LATITUDE,LONGITUDE,CNTLNDVAL,CNTIMPVAL,LASTSALEDATE,DEED',
  ],
}
const valid = (id) => typeof id === 'string' && /^[0-9]{9}$/.test(id) && !/^0+$/.test(id)
function request(name, id) {
  const [service, fields] = layers[name]
  return {
    method: 'GET',
    url: 'https://maps.nnva.gov/gis/rest/services/Operational/' + service + '/MapServer/0/query',
    multiValueQueryString: {
      where: ["PARCELID='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
// A second site or parcel row is ambiguous even with the same APN.
function row(name, id, d) {
  if (
    !valid(id) ||
    d?.error ||
    d?.exceededTransferLimit ||
    !Array.isArray(d?.features) ||
    d.features.length !== 1
  )
    return null
  const a = d.features[0]?.attributes,
    keys = layers[name][1].split(',')
  if (
    a?.PARCELID !== id ||
    Object.keys(a).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(a, k))
  )
    return null
  return a
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]]
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_ID')
  const name = 'parcels'
  const res = await tools.http.request(request(name, id))
  if (res.status !== 200) throw Error('NEWPORT_NEWS_HTTP_ERROR')
  if (!row(name, id, res.json())) throw Error('INVALID_LAYER_RESPONSE')
  await tools.capture.save(name, res)
}
