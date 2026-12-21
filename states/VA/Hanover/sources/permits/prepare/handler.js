// Hanover County GIS via Esri. Snapshot of single-family permits, no current status.
const url =
  'https://services2.arcgis.com/sKZWgJlU6SekCzQV/arcgis/rest/services/Single_Family_Permits_2019_to_Present/FeatureServer/0/query'
const selection = 'Permit_Number,GPIN_1,Issue_Date'
const fields = selection + ',Address_1'
const day = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  v >= '1900-01-01' &&
  v < '9999-12-31' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
function selector(r) {
  return (
    Object.keys(r ?? {})
      .sort()
      .join() === 'issued,parcel,permit' &&
    typeof r.permit === 'string' &&
    /^BI\d{2}-\d{8}-[A-Z]$/.test(r.permit) &&
    typeof r.parcel === 'string' &&
    /^\d{4}-\d{2}-\d{4}$/.test(r.parcel) &&
    r.parcel !== '0000-00-0000' &&
    day(r.issued)
  )
}
function query(r) {
  return {
    where: [
      "Permit_Number='" +
        r.permit +
        "' AND GPIN_1='" +
        r.parcel +
        "' AND Issue_Date=DATE '" +
        r.issued +
        "'",
    ],
    outFields: [fields],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function row(a) {
  return { permit: a?.Permit_Number, parcel: a?.GPIN_1, issued: a?.Issue_Date }
}
function permit(d, r) {
  if (
    d?.error ||
    d?.exceededTransferLimit ||
    !Array.isArray(d?.features) ||
    d.features.length !== 1
  )
    return null
  const a = d.features[0]?.attributes,
    v = row(a)
  if (
    !selector(v) ||
    v.permit !== r.permit ||
    v.parcel !== r.parcel ||
    v.issued !== r.issued ||
    Object.keys(a).length !== 4 ||
    !Object.hasOwn(a, 'Address_1')
  )
    return null
  return a
}
function windowFor(from, to) {
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  return "Issue_Date >= DATE '" + from + "' AND Issue_Date < DATE '" + end + "'"
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !day(from) || !day(to) || from > to)
    throw Error('INVALID_DATE_RANGE')
  const res = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [windowFor(from, to)],
      outFields: [selection],
      returnGeometry: ['false'],
      orderByFields: ['Issue_Date,Permit_Number,GPIN_1'],
      resultRecordCount: ['1000'],
      f: ['json'],
    },
  })
  if (res.status !== 200) throw Error('LIST_HTTP_FAILURE')
  const d = res.json()
  if (d?.error || !Array.isArray(d?.features)) throw Error('INVALID_PERMIT_LIST')
  if (d.exceededTransferLimit || d.features.length >= 1000) throw Error('NARROW_DATE_RANGE')
  const seen = new Set()
  return d.features.map((f) => {
    const r = row(f?.attributes)
    if (!selector(r) || r.issued < from || r.issued > to || seen.has(r.permit))
      throw Error('INVALID_PERMIT_LIST_ROW')
    seen.add(r.permit)
    return r
  })
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length || !selector(input)) throw Error('INVALID_PERMIT_SELECTOR')
  const res = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(input) })
  if (res.status !== 200) throw Error('PERMIT_HTTP_FAILURE')
  if (!permit(res.json(), input)) throw Error('INVALID_PERMIT_RESPONSE')
  await tools.capture.save('permit', res)
}
