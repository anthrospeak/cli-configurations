const layer =
  'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/COASTAL_ENV_PERM/MapServer/1/query'
const isDay = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0) throw Error('Invalid permit date')
  return new Date(ms).toISOString().slice(0, 10)
}
function issueRange(date) {
  if (!isDay(date)) throw Error('Expected issue date')
  return (
    "PERMIT_NUM LIKE 'WL%' AND STATUS='Issued' AND ISSUE_DATE >= DATE '" +
    date +
    "' AND ISSUE_DATE < DATE '" +
    day(Date.parse(date) + 86400000) +
    "'"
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
    !/^WL\d{6}(?: [A-Z0-9-]+)*$/.test(row.permit_number)
  )
    throw Error('Expected an unchanged issue-list row')
  return (
    'OBJECTID=' +
    row.object_id +
    " AND PERMIT_NUM='" +
    row.permit_number +
    "' AND " +
    issueRange(row.issued)
  )
}
function key(r) {
  if (!Number.isSafeInteger(r.OBJECTID)) throw Error('Missing object ID')
  if (
    r.STATUS !== 'Issued' ||
    !/^WL-/.test(r.FIRST_MONUMENT_DIRDIST) ||
    !/^https:\/\/prodapps\.dep\.state\.fl\.us\/bcms\/secure\/PermitDetails\/getPermit\/\d+$/.test(
      r.SUMMARY_REPORT,
    )
  )
    throw Error('Wrong county, status or permit reference')
  const row = {
    object_id: String(r.OBJECTID),
    permit_number: r.PERMIT_NUM,
    issued: day(r.ISSUE_DATE),
  }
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
  const result = [],
    seen = new Set()
  for (let date = from; date <= to; date = day(Date.parse(date) + 86400000)) {
    const { records } = await request(tools, issueRange(date))
    for (const record of records) {
      const row = key(record)
      if (row.issued !== date || seen.has(row.object_id))
        throw Error('Duplicate or out-of-range permit')
      result.push(row)
      seen.add(row.object_id)
    }
  }
  return { rows: result, portal_total: result.length, listed_count: result.length }
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('No permit parameters accepted')
  const where = selector(input)
  const { response, records } = await request(tools, where)
  if (records.length !== 1 || selector(key(records[0])) !== where)
    throw Error('Missing or inconsistent permit')
  await tools.capture.save('permit', response)
}
