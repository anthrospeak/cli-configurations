// City of Savannah's public commercial, residential and site permit layers.
const layers = {
  'Building Commercial Permit': 'BuildingPermit_FC/MapServer/0',
  'Building Residential Permit': 'BuildingPermit_FC/MapServer/1',
  'Site Development Permit': 'BuildingPermit/MapServer/0',
}
const endpoint = (type) =>
  'https://pub.sagis.org/arcgis/rest/services/Savannah/' +
  layers[type] +
  '/query'
const fields = ['OBJECTID', 'PermitNumber', 'PermitType', 'IssuedDate_DATE']
function valid(row) {
  return (
    row &&
    Number.isSafeInteger(row.OBJECTID) &&
    row.OBJECTID > 0 &&
    typeof row.PermitNumber === 'string' &&
    /^[A-Z0-9-]+$/i.test(row.PermitNumber) &&
    Object.hasOwn(layers, row.PermitType) &&
    Number.isSafeInteger(row.IssuedDate_DATE) &&
    row.IssuedDate_DATE > 0 &&
    row.IssuedDate_DATE % 86400000 === 0
  )
}
function single(data, type, id) {
  const a = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !valid(a) ||
    a.PermitType !== type ||
    a.OBJECTID !== id
  )
    throw Error('Unexpected Savannah permit response')
  return a
}
const detail = (id) => ({
  where: ['OBJECTID=' + id],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
const date = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s
async function request(tools, type, q) {
  const r = await tools.http.request({
    url: endpoint(type),
    method: 'GET',
    multiValueQueryString: q,
  })
  if (r.status !== 200) throw Error('Permit HTTP ' + r.status)
  return r
}
const listed = (row) =>
  valid(row) &&
  Object.keys(row).length === fields.length &&
  fields.every((k) => Object.hasOwn(row, k))
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !date(from) || !date(to) || from > to)
    throw Error('Supply only valid issue dates')
  const rows = [],
    seen = new Set()
  for (const type of Object.keys(layers)) {
    for (let offset = 0; ; ) {
      const response = await request(tools, type, {
        where: [
          "IssuedDate_DATE >= DATE '" +
            from +
            "' AND IssuedDate_DATE <= DATE '" +
            to +
            "'",
        ],
        outFields: [fields.join(',')],
        returnGeometry: ['false'],
        orderByFields: ['OBJECTID'],
        resultOffset: [String(offset)],
        resultRecordCount: ['1000'],
        f: ['json'],
      })
      const data = response.json()
      if (
        data.error ||
        !Array.isArray(data.features) ||
        (!data.features.length && data.exceededTransferLimit)
      )
        throw Error('Incomplete permit search')
      for (const { attributes: a } of data.features) {
        if (
          !listed(a) ||
          a.PermitType !== type ||
          a.IssuedDate_DATE < Date.parse(from) ||
          a.IssuedDate_DATE > Date.parse(to) ||
          seen.has(type + a.OBJECTID)
        )
          throw Error('Unexpected dated permit row')
        seen.add(type + a.OBJECTID)
        rows.push(a)
      }
      if (!data.exceededTransferLimit) break
      offset += data.features.length
    }
  }
  return { rows, listed_count: rows.length, truncated: false, gaps: [] }
}
export async function fetch({ input, params, tools }) {
  if (!listed(input) || Object.keys(params ?? {}).length)
    throw Error('Only an unmodified Savannah list row is accepted')
  const reply = await request(tools, input.PermitType, detail(input.OBJECTID))
  const a = single(reply.json(), input.PermitType, input.OBJECTID)
  if (fields.some((k) => a[k] !== input[k]))
    throw Error('Permit changed since list')
  await tools.capture.save('permit', reply)
}
