// City of Cambridge Inspectional Services, Roof - Building Permit (PDDL 1.0).
const url = 'https://data.cambridgema.gov/resource/79ih-g44d.json'
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Expected a calendar date')
  return value
}
function dateOf(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT00:00:00(?:\.000)?$/.test(value)
  )
    throw Error('Invalid Cambridge date')
  return day(value.slice(0, 10))
}
function number(id) {
  if (typeof id !== 'string' || !/^[1-9]\d{0,14}$/.test(id))
    throw Error('Invalid Cambridge roof permit ID')
  return id
}
function query(id) {
  return { id: [number(id)], $limit: ['2'] }
}
function permit(data, id) {
  if (
    !Array.isArray(data) ||
    data.length !== 1 ||
    data[0].id !== id ||
    data[0].permit_type !== 'Roof'
  )
    throw Error('Missing, ambiguous or conflicting Cambridge permit')
  const row = data[0]
  dateOf(row.issue_date)
  return row
}
async function get(tools, filters) {
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: filters,
  })
  if (reply.status !== 200) throw Error('Cambridge permit HTTP ' + reply.status)
  return reply
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || day(from) > day(to))
    throw Error('Only an ordered date range is supported')
  const rows = [],
    seen = new Set()
  for (let offset = 0; ; offset += 500) {
    const response = await get(tools, {
      $select: ['id,issue_date'],
      $where: [
        "issue_date between '" +
          from +
          "T00:00:00' and '" +
          to +
          "T23:59:59.999'",
      ],
      $order: ['issue_date,id'],
      $limit: ['500'],
      $offset: [String(offset)],
    })
    const page = response.json()
    if (!Array.isArray(page) || page.length > 500)
      throw Error('Invalid permit listing')
    for (const r of page) {
      const issued = dateOf(r.issue_date),
        id = number(r.id)
      if (issued < from || issued > to || seen.has(id))
        throw Error('Duplicate or out-of-range permit')
      seen.add(id)
      rows.push({ request_identifier: id, issued })
    }
    if (page.length < 500) break
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join(',') !== 'issued,request_identifier'
  )
    throw Error('Expected an unchanged Cambridge list row')
  const id = number(input.request_identifier),
    issued = day(input.issued)
  const reply = await get(tools, query(id))
  const r = permit(reply.json(), id)
  if (dateOf(r.issue_date) !== issued)
    throw Error('Permit issue date disagrees with list')
  await tools.capture.save('permit', reply)
}
