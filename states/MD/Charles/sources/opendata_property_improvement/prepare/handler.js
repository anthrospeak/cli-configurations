const url = 'https://opendata.maryland.gov/resource/bjy7-trsw.json'
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Expected a calendar day')
  return s
}
function day(s) {
  if (typeof s !== 'string' || !s.endsWith('T00:00:00.000'))
    throw Error('Unexpected permit timestamp')
  return date(s.slice(0, -13))
}
function number(value) {
  if (typeof value !== 'string' || !/^(?:RESD|MIR|MIC|COMM|SOLA|SIGN|POOL|DEMO)-\d{6}$/.test(value))
    throw Error('Malformed building permit number')
  return value
}
function query(id, issued) {
  return {
    county: ['CHAR'],
    full_jurisdiction: ['Charles'],
    permit_no: [number(id)],
    permit_issue_date: [date(issued) + 'T00:00:00.000'],
  }
}
function permit(rows, q) {
  if (!Array.isArray(rows) || rows.length !== 1) throw Error('Expected one building permit')
  const r = rows[0]
  const issued = day(r.permit_issue_date)
  const expected = query(r.permit_no, issued)
  if (
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v)) ||
    r.county !== 'CHAR' ||
    r.full_jurisdiction !== 'Charles' ||
    r.permit_issue_year !== issued.slice(0, 4) ||
    +r.permit_issue_month !== +issued.slice(5, 7) ||
    (r.acctid && r.acctid !== 'NO ID' &&
      (typeof r.acctid !== 'string' || !/^09\d{8}$/.test(r.acctid) || /^090+$/.test(r.acctid))) ||
    !['AAR', 'NEW'].includes(r.permit_type) ||
    !['Residential', 'Nonresidential'].includes(r.permit_class)
  )
    throw Error('Conflicting permit, jurisdiction, date or parcel')
  return r
}

async function get(tools, multiValueQueryString) {
  const res = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (res.status !== 200) throw Error('Statewide building permits HTTP ' + res.status)
  return res
}
export async function list({ from, to, params, tools, ...extra }) {
  if (Object.keys(params ?? {}).length || Object.keys(extra).length || date(from) > date(to))
    throw Error('Expected only an inclusive issue date range')
  const result = [],
    seen = new Set()
  for (let offset = 0; ; offset += 1000) {
    const reply = await get(tools, {
      county: ['CHAR'],
      full_jurisdiction: ['Charles'],
      $select: ['permit_issue_date,permit_no'],
      $where: [
        "permit_issue_date between '" + from + "T00:00:00.000' and '" + to + "T23:59:59.999'",
      ],
      $order: ['permit_issue_date,permit_no,:id'],
      $limit: ['1000'],
      $offset: [String(offset)],
    })
    const rows = reply.json()
    if (!Array.isArray(rows) || rows.length > 1000) throw Error('Unexpected permit page')
    for (const r of rows) {
      const issued = day(r.permit_issue_date),
        id = number(r.permit_no)
      if (issued < from || issued > to || seen.has(id))
        throw Error('Duplicate permit or incorrect date window')
      seen.add(id)
      result.push({ request_identifier: id, issued })
    }
    if (rows.length < 1000) return result
  }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(params ?? {}).length ||
    Object.keys(input).sort().join() !== 'issued,request_identifier'
  )
    throw Error('Only a listed permit is accepted')
  const q = query(input.request_identifier, input.issued)
  const res = await get(tools, q)
  permit(res.json(), q)
  await tools.capture.save('permit', res)
}
