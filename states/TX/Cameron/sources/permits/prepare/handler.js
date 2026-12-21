// City of Brownsville GIS issued building permits via Esri ArcGIS, item a5122ab2c954471c90956cfecd5ee5f3.
// https://www.esri.com/en-us/legal/overview. DateOnly fields are local calendar days.
const url =
  'https://services2.arcgis.com/6oaLMZEZlktbQpyi/arcgis/rest/services/Issued_Building_Permits_view/FeatureServer/0/query'
const fields = 'PermitNumber,IssuedDate,SubmitDate,PermitType,PermitStatus,Address'
const day = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  v > '1900-01-01' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
function selector(r) {
  return (
    Object.keys(r ?? {})
      .sort()
      .join() === 'IssuedDate,PermitNumber' &&
    day(r.IssuedDate) &&
    typeof r.PermitNumber === 'string' &&
    /^[A-Z0-9][A-Z0-9-]{1,49}$/.test(r.PermitNumber)
  )
}
function query(r) {
  return {
    where: ["PermitNumber = '" + r.PermitNumber + "' AND IssuedDate = DATE '" + r.IssuedDate + "'"],
    outFields: [fields],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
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
  const p = d.features[0]?.attributes
  if (
    !p ||
    p.PermitNumber !== r.PermitNumber ||
    p.IssuedDate !== r.IssuedDate ||
    Object.keys(p).length !== fields.split(',').length ||
    !fields.split(',').every((k) => p[k] === null || typeof p[k] === 'string')
  )
    return null
  return p
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !day(from) || !day(to) || from > to)
    throw Error('INVALID_DATE_RANGE')
  const res = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["IssuedDate BETWEEN DATE '" + from + "' AND DATE '" + to + "'"],
      outFields: ['PermitNumber,IssuedDate'],
      returnGeometry: ['false'],
      orderByFields: ['IssuedDate,PermitNumber'],
      resultRecordCount: ['1000'],
      f: ['json'],
    },
  })
  if (res.status !== 200) throw Error('LIST_HTTP_FAILURE')
  const d = res.json()
  if (d?.error || !Array.isArray(d?.features)) throw Error('INVALID_PERMIT_LIST')
  if (d.exceededTransferLimit || d.features.length >= 1000) throw Error('NARROW_DATE_RANGE')
  const rows = d.features.map((f) => f?.attributes)
  const ids = new Set()
  for (const r of rows) {
    if (!selector(r) || r.IssuedDate < from || r.IssuedDate > to || ids.has(r.PermitNumber))
      throw Error('INVALID_PERMIT_LIST_ROW')
    ids.add(r.PermitNumber)
  }
  return rows
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length || !selector(input)) throw Error('INVALID_PERMIT_SELECTOR')
  const res = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(input) })
  if (res.status !== 200) throw Error('PERMIT_HTTP_FAILURE')
  if (!permit(res.json(), input)) throw Error('INVALID_PERMIT_RESPONSE')
  await tools.capture.save('permit', res)
}
