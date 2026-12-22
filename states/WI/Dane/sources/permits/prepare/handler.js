// Village of Waunakee, residential building permit ledger via Esri ArcGIS.
// https://www.arcgis.com/home/item.html?id=930ea0d26f8941ca8d2f9031f780d909
// https://www.esri.com/en-us/legal/terms/web-site-service
const url =
  'https://services7.arcgis.com/ITFBFLQBvUvHAQ7d/arcgis/rest/services/Residential_Permits_Rebuilt/FeatureServer/0/query'
const selection = 'Permit,Parcel_Final,Issue_Date'
const fields =
  selection +
  ',Related_Permits,Permit_Status,Address_Clean,Address_As_Written,Address_Source,Parcel_Source,Data_Reliability,Reliability_Reason,Fee,Is_Replacement,Housing_Type,Occupancy_Date'
const day = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  v >= '2000-01-01' &&
  v < '9999-12-31' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
function selector(r) {
  return (
    Object.keys(r ?? {})
      .sort()
      .join() === 'issued,parcel,permit' &&
    typeof r.permit === 'string' &&
    /^\d{2,4}-\d{1,6}$/.test(r.permit) &&
    typeof r.parcel === 'string' &&
    /^\d{4}-\d{3}-\d{4}-\d$/.test(r.parcel) &&
    r.parcel !== '0000-000-0000-0' &&
    day(r.issued)
  )
}
function query(r) {
  return {
    where: [
      "Permit='" +
        r.permit +
        "' AND Parcel_Final='" +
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
  return { permit: a?.Permit, parcel: a?.Parcel_Final, issued: a?.Issue_Date }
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
    Object.keys(a).sort().join() !== fields.split(',').sort().join()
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
      orderByFields: ['Issue_Date,Permit,Parcel_Final'],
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
