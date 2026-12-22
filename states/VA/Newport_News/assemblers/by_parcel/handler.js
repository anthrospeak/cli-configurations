// City of Newport News GeoHub, Parcels and Address Points. Request no
// owner, correspondence, taxpayer link or unallocated price fields.
const layers = {
  parcels: [
    'Parcel',
    'PARCELID,SITEADDRESS,PRPRTYDSCRP,SUBDIVDSCRP,ZONE,USEDSCRP,CLASSDSCRP,RESYRBLT,RESSTRTYP,FLOORCOUNT,LIVUNIT,LATITUDE,LONGITUDE,CNTLNDVAL,CNTIMPVAL,LASTSALEDATE,DEED',
  ],
  sites: [
    'Address',
    'PARCELID,FULLADDR,ADDRNUM,UNITTYPE,UNITID,MUNICIPALITY,ZIP5,ZIP4,STATUS,ROADPREDIR,ROADNAME,ROADTYPE,ROADPOSTDIR',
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
function matches(actual, name, id) {
  const expected = request(name, id)
  const q = actual?.multiValueQueryString
  return (
    actual?.url === expected.url &&
    actual.method === 'GET' &&
    Object.keys(actual).sort().join() === 'method,multiValueQueryString,url' &&
    q &&
    Object.keys(q).length === Object.keys(expected.multiValueQueryString).length &&
    Object.entries(expected.multiValueQueryString).every(
      ([k, [v]]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v,
    )
  )
}
const names = Object.keys(layers)
// Join only on the unchanged nine-character APN. Both layers also have to
// agree on the displayed site, including any unit.
export async function assemble({ sources, tools, emit }) {
  const records = new Map()
  for (const name of names) {
    for (const input of sources[name]) {
      const [c] = input.captures
      const id = /^PARCELID='([0-9]{9})'$/.exec(c?.request?.multiValueQueryString?.where?.[0])?.[1]
      if (
        !valid(id) ||
        input.captures.length !== 1 ||
        c.name !== name ||
        !matches(c.request, name, id) ||
        (input.source_http_request && !matches(input.source_http_request, name, id)) ||
        (input.request_identifier != null && input.request_identifier !== id) ||
        (input.parcel != null && input.parcel.parcel_identifier !== id)
      )
        throw Error('INVALID_LAYER_REQUEST')
      const a = row(name, id, JSON.parse(tools.readText(c)))
      if (!a) throw Error('INVALID_LAYER_ROWS')
      const site = name === 'parcels' ? a.SITEADDRESS : a.FULLADDR
      if (typeof site !== 'string' || !site.trim()) throw Error('MISSING_SITE')
      const rec = records.get(id) ?? { site: site.trim().toUpperCase() }
      if (rec[name]) throw Error('DUPLICATE_LAYER')
      if (rec.site !== site.trim().toUpperCase()) throw Error('SITE_CONFLICT')
      rec[name] = c
      records.set(id, rec)
    }
  }
  for (const [id, rec] of records) {
    if (names.some((n) => !rec[n])) throw Error('MISSING_LAYER')
    await emit({
      record_key: id,
      parcel: { parcel_identifier: id },
      captures: names.map((name) => ({ name, from: rec[name] })),
    })
  }
}
