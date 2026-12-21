const url =
  'https://www.portlandmaps.com/arcgis/rest/services/Public/BDS_Permit/MapServer/22/query'
const kinds = {
  ET: 'Electrical',
  PT: 'Plumbing',
  MT: 'MechanicalHVAC',
  RS: 'ResidentialConstruction',
  CO: 'CommercialConstruction',
  SD: 'SiteDevelopment',
  FS: 'FireProtectionSystem',
}
const application = /^\d{4}-\d{6}-[A-Z0-9]{3}-\d{2}-(ET|PT|MT|RS|CO|SD|FS)$/
// ArcGIS stores Pacific local timestamps and returns epoch milliseconds. US Pacific rules since 1987.
function day(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ms < Date.UTC(1987, 0, 1, 8) ||
    ms >= Date.UTC(2100, 0, 1)
  )
    throw Error('Invalid Portland permit timestamp')
  const year = new Date(ms).getUTCFullYear()
  function sunday(month, date, hour) {
    const start = Date.UTC(year, month, date, hour)
    return start + ((7 - new Date(start).getUTCDay()) % 7) * 86400000
  }
  const start = year >= 2007 ? sunday(2, 8, 10) : sunday(3, 1, 10)
  const end = year >= 2007 ? sunday(10, 1, 9) : sunday(9, 25, 9)
  return new Date(ms - (ms >= start && ms < end ? 7 : 8) * 3600000)
    .toISOString()
    .slice(0, 10)
}
function key(a) {
  if (
    a.COUNTY !== 'Multnomah' ||
    !Number.isSafeInteger(a.FOLDERKEY) ||
    a.FOLDERKEY <= 0 ||
    typeof a.APPLICATION !== 'string' ||
    !application.test(a.APPLICATION) ||
    a.APPLICATION.slice(-2) !== a.FOLDERTYPE ||
    !Object.hasOwn(kinds, a.FOLDERTYPE)
  )
    throw Error('Wrong county or permit identity')
  return {
    folder: String(a.FOLDERKEY),
    permit: a.APPLICATION,
    issued: day(a.ISSUED),
  }
}
function where(row) {
  return (
    "COUNTY='Multnomah' AND FOLDERKEY=" +
    row.folder +
    " AND APPLICATION='" +
    row.permit +
    "' AND " +
    range(row.issued, row.issued)
  )
}
function range(from, to) {
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  return "ISSUED >= DATE '" + from + "' AND ISSUED < DATE '" + next + "'"
}
async function query(tools, filter, fields) {
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [filter],
      outFields: [fields],
      orderByFields: ['FOLDERKEY ASC'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200)
    throw Error('PortlandMaps HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete BDS response. Use a shorter date range.')
  return { response, rows: data.features.map((f) => f.attributes) }
}
function date(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || !date(from) || !date(to) || from > to)
    throw Error('Supply issue dates only')
  const filter =
    "COUNTY='Multnomah' AND FOLDERTYPE IN ('" +
    Object.keys(kinds).join("','") +
    "') AND " +
    range(from, to)
  const { rows } = await query(
    tools,
    filter,
    'FOLDERKEY,APPLICATION,FOLDERTYPE,ISSUED,COUNTY',
  )
  const ids = new Set()
  return rows.map((a) => {
    const row = key(a)
    if (ids.has(row.folder) || row.issued < from || row.issued > to)
      throw Error('Duplicate or out-of-range permit')
    ids.add(row.folder)
    return row
  })
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Object.keys(input).sort().join() !== 'folder,issued,permit' ||
    typeof input.folder !== 'string' ||
    !/^[1-9]\d{0,12}$/.test(input.folder) ||
    typeof input.permit !== 'string' ||
    !application.test(input.permit) ||
    !date(input.issued)
  )
    throw Error('Expected unchanged BDS issue row')
  const { response, rows } = await query(tools, where(input), '*')
  if (rows.length !== 1) throw Error('Expected exactly one permit')
  const found = key(rows[0])
  if (Object.keys(found).some((k) => found[k] !== input[k]))
    throw Error('Permit listing conflict')
  await tools.capture.save('permit', response)
}
