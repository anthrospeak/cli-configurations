const url = 'https://opendata.maryland.gov/resource/bjy7-trsw.json'
const jurisdiction = { county: ['HOWA'], full_jurisdiction: ['Howard'] }
const projection = [
  'county',
  'full_jurisdiction',
  'permit_no',
  'permit_issue_date',
  'permit_issue_year',
  'permit_issue_month',
  'acctid',
  'site_address',
  'permit_type',
  'permit_class',
  'building_use',
  'desc_work',
  'permit_status',
  'use_occupancy_date',
  'ou_issue_year',
  'ou_issue_month',
  'water_service',
  'sewer_service',
].join(',')
function date(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function day(timestamp) {
  if (typeof timestamp !== 'string' || !timestamp.endsWith('T00:00:00.000')) return null
  const value = timestamp.slice(0, -13)
  return date(value) ? value : null
}
const valid = (id) => typeof id === 'string' && /^B[0-9]{8}$/.test(id)
function query(id, issued) {
  return {
    ...jurisdiction,
    permit_no: [id],
    permit_issue_date: [issued + 'T00:00:00.000'],
    $select: [projection],
  }
}
function matches(row, id, issued) {
  return (
    valid(id) &&
    date(issued) &&
    row?.permit_no === id &&
    row.county === 'HOWA' &&
    row.full_jurisdiction === 'Howard' &&
    day(row.permit_issue_date) === issued &&
    row.permit_issue_year === issued.slice(0, 4) &&
    Number(row.permit_issue_month) === Number(issued.slice(5, 7))
  )
}

async function get(tools, multiValueQueryString) {
  const res = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (res.status !== 200) throw Error('SBPRS request failed: ' + res.status)
  return res
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !date(from) || !date(to) || from > to)
    throw Error('Only inclusive issue dates are accepted')
  const filter = {
    ...jurisdiction,
    $where: ["permit_issue_date between '" + from + "T00:00:00.000' and '" + to + "T23:59:59.999'"],
  }
  const count = (await get(tools, { ...filter, $select: ['count(*) as total'] })).json()
  if (!Array.isArray(count) || count.length !== 1 || !/^\d+$/.test(count[0]?.total))
    throw Error('Missing permit count')
  const total = Number(count[0].total)
  const rows = [],
    seen = new Set()
  for (let offset = 0; offset < total; offset += 1000) {
    const page = (
      await get(tools, {
        ...filter,
        $select: ['permit_no,permit_issue_date'],
        $order: ['permit_issue_date,permit_no,:id'],
        $limit: ['1000'],
        $offset: [String(offset)],
      })
    ).json()
    if (!Array.isArray(page) || page.length !== Math.min(1000, total - offset))
      throw Error('Incomplete or changed permit list')
    for (const row of page) {
      const id = row?.permit_no,
        issued = day(row?.permit_issue_date)
      if (!valid(id) || !issued || issued < from || issued > to || seen.has(id))
        throw Error('Invalid, out-of-window or duplicate permit')
      rows.push({ request_identifier: id, issued })
      seen.add(id)
    }
  }
  return { rows, portal_total: total, listed_count: rows.length, truncated: false, gaps: [] }
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier,
    issued = input?.issued
  if (
    Object.keys(params ?? {}).length ||
    !valid(id) ||
    !date(issued) ||
    Object.keys(input).sort().join() !== 'issued,request_identifier'
  )
    throw Error('Expected a listed permit and issue date')
  const res = await get(tools, query(id, issued))
  const rows = res.json()
  if (!Array.isArray(rows) || rows.length !== 1 || !matches(rows[0], id, issued))
    throw Error('Missing, duplicate or conflicting permit')
  await tools.capture.save('permit', res)
}
