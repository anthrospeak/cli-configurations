// Jefferson Central Appraisal District, Esri item 6b614eb80b8a44239c301e6d9ad34f1e.
// This export has one building permit slot per parcel. Dates use the service's UTC reference.
const url =
  'https://services.arcgis.com/ZXAF35aJr7XcgDMv/arcgis/rest/services/JCAD_Parcels/FeatureServer/1/query'
const selection = 'PACS_Bldg_Permit_ID,Prop_ID,bldg_permit_issue_dt'
const fields =
  selection +
  ',Parcel_No,bldg_permit_num,situs,situs_street_prefx,situs_street,situs_street_sufix,situs_city,situs_state,situs_zip'
const day = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  v > '1900-01-01' &&
  v < '9999-12-31' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const digits = (x) => typeof x === 'string' && /^[1-9]\d{0,9}$/.test(x)
function selector(r) {
  return (
    Object.keys(r ?? {})
      .sort()
      .join() === 'issued,parcel,permit' &&
    digits(r.permit) &&
    digits(r.parcel) &&
    day(r.issued)
  )
}
function windowFor(from, to) {
  return (
    "bldg_permit_issue_dt >= DATE '" +
    from +
    "' AND bldg_permit_issue_dt < DATE '" +
    iso(Date.parse(to) + 86400000) +
    "'"
  )
}
function query(r) {
  return {
    where: [
      'PACS_Bldg_Permit_ID = ' +
        r.permit +
        ' AND Prop_ID = ' +
        r.parcel +
        ' AND ' +
        windowFor(r.issued, r.issued),
    ],
    outFields: [fields],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function row(a) {
  if (
    !Number.isSafeInteger(a?.PACS_Bldg_Permit_ID) ||
    !Number.isSafeInteger(a.Prop_ID) ||
    !Number.isSafeInteger(a.bldg_permit_issue_dt) ||
    Math.abs(a.bldg_permit_issue_dt) > 8640000000000000
  )
    return null
  return {
    permit: String(a.PACS_Bldg_Permit_ID),
    parcel: String(a.Prop_ID),
    issued: iso(a.bldg_permit_issue_dt),
  }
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
    !v ||
    v.permit !== r.permit ||
    v.parcel !== r.parcel ||
    v.issued !== r.issued ||
    Object.keys(a).length !== fields.split(',').length ||
    !fields.split(',').every((k) => Object.hasOwn(a, k)) ||
    (a.Parcel_No != null && a.Parcel_No !== r.parcel.padStart(9, '0'))
  )
    return null
  return a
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
      orderByFields: ['bldg_permit_issue_dt,PACS_Bldg_Permit_ID,Prop_ID'],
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
    if (!selector(r) || r.issued < from || r.issued > to || seen.has(r.permit + ':' + r.parcel))
      throw Error('INVALID_PERMIT_LIST_ROW')
    seen.add(r.permit + ':' + r.parcel)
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
