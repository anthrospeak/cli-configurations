const layer =
  'https://intervector.leoncountyfl.gov/intervector/rest/services/MapServices/TLC_OverlayPermitsActive_D_WM/MapServer/0/query'
const isDay = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid permit date')
  return new Date(ms).toISOString().slice(0, 10)
}
function issueRange(date) {
  if (!isDay(date)) throw Error('Expected issue date')
  return (
    "IssuedDate >= DATE '" + date + "' AND IssuedDate < DATE '" + day(Date.parse(date) + 86400000) + "'"
  )
}
function selector(row) {
  if (
    !row ||
    Array.isArray(row) ||
    Object.keys(row).length !== 3 ||
    Object.keys(row).sort().join() !== 'issued,object_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.-]{2,40}$/.test(row.permit_number)
  )
    throw Error('Expected an unchanged issue-list row')
  return (
    'OBJECTID=' +
    row.object_id +
    " AND PermitNum='" +
    row.permit_number +
    "' AND " +
    issueRange(row.issued)
  )
}
function key(r) {
  if (!['Leon County', 'City of Tallahassee'].includes(r.Jurisdiction) || r.Jurisdiction !== r.Publisher)
    throw Error('Wrong or conflicting permitting authority')
  if (!Number.isSafeInteger(r.OBJECTID)) throw Error('Missing object ID')
  const row = { object_id: String(r.OBJECTID), permit_number: r.PermitNum, issued: day(r.IssuedDate) }
  selector(row)
  return row
}
const query = (where) => ({
  where: [where],
  outFields: ['*'],
  returnGeometry: ['false'],
  orderByFields: ['OBJECTID ASC'],
  f: ['json'],
})
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Invalid or truncated permit result')
  return data.features.map((f) => f.attributes)
}
async function request(tools, where) {
  const response = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: query(where),
  })
  if (response.status !== 200) throw Error('Permit query HTTP ' + response.status)
  return { response, records: rows(response.json()) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || !isDay(from) || !isDay(to) || from > to)
    throw Error('Use inclusive dates only')
  const where = issueRange(from).split(' AND ')[0] + ' AND ' + issueRange(to).split(' AND ')[1]
  const { records } = await request(tools, where)
  const seen = new Set()
  return records.map((record) => {
    const row = key(record)
    if (row.issued < from || row.issued > to || seen.has(row.object_id) || seen.has(row.permit_number))
      throw Error('Duplicate or out-of-range permit')
    seen.add(row.object_id)
    seen.add(row.permit_number)
    return row
  })
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('No permit parameters accepted')
  const where = selector(input)
  const { response, records } = await request(tools, where)
  if (records.length !== 1 || selector(key(records[0])) !== where)
    throw Error('Missing or inconsistent permit')
  await tools.capture.save('permit', response)
}
