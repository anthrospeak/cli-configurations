const url = 'https://data.norfolk.gov/resource/fahm-yuh4.json'
const projection =
  'permit_number,issue_date,tax_account,address,type,use_class,work_type,status,application_date,finaled_date,total_fee'
const valid = (id) => typeof id === 'string' && /^[A-Z0-9][A-Z0-9-]{2,39}$/.test(id)
function date(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function day(v) {
  return typeof v === 'string' &&
    v.endsWith('T00:00:00.000') &&
    date(v.slice(0, 10)) &&
    v.length === 23
    ? v.slice(0, 10)
    : null
}
function query(id, issued) {
  return {
    permit_number: [id],
    issue_date: [issued + 'T00:00:00.000'],
    $select: [projection],
    $limit: ['2'],
  }
}
function matches(rows, id, issued) {
  return (
    valid(id) &&
    date(issued) &&
    Array.isArray(rows) &&
    rows.length === 1 &&
    rows[0]?.permit_number === id &&
    day(rows[0].issue_date) === issued &&
    Object.entries(rows[0]).every(
      ([k, v]) => projection.split(',').includes(k) && typeof v === 'string',
    )
  )
}
async function get(tools, multiValueQueryString) {
  const res = await tools.http.request({ method: 'GET', url, multiValueQueryString })
  if (res.status !== 200) throw Error('PERMIT_HTTP_ERROR')
  return res
}
// One bounded request per invocation. Split wide windows instead of returning a partial list.
export async function list({ from, to, params, tools }) {
  if (!date(from) || !date(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('INVALID_ISSUE_WINDOW')
  const response = await get(tools, {
    $select: ['permit_number,issue_date'],
    $where: ["issue_date between '" + from + "T00:00:00.000' and '" + to + "T23:59:59.999'"],
    $order: ['issue_date,permit_number'],
    $limit: ['5001'],
  })
  const data = response.json()
  if (!Array.isArray(data) || data.length > 5000) throw Error('INVALID_OR_OVERSIZE_WINDOW')
  const seen = new Set()
  const rows = data.map((r) => {
    const id = r?.permit_number,
      issued = day(r?.issue_date)
    if (!valid(id) || !issued || issued < from || issued > to || seen.has(id))
      throw Error('INVALID_OR_DUPLICATE_PERMIT')
    seen.add(id)
    return { request_identifier: id, issued }
  })
  return { rows, listed_count: rows.length, truncated: false, gaps: [] }
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier,
    issued = input?.issued
  if (
    Object.keys(input ?? {})
      .sort()
      .join() !== 'issued,request_identifier' ||
    Object.keys(params ?? {}).length ||
    !valid(id) ||
    !date(issued)
  )
    throw Error('INVALID_LIST_ROW')
  const response = await get(tools, query(id, issued))
  if (!matches(response.json(), id, issued)) throw Error('INVALID_PERMIT_ROWS')
  await tools.capture.save('permit', response)
}
