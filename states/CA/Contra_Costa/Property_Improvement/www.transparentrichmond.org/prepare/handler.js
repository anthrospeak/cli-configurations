const url = 'https://www.transparentrichmond.org/resource/tkbh-qmdj.json'
// Permit TRAK also contains inspections, applications, estimates and plan checks.
const types = ['BLDG', 'BLD2', 'BLD FURNACE CHANGE OUT']
for (const use of ['RESIDENTIAL', 'COMMERCIAL', 'INDUSTRIAL'])
  for (const trade of ['', 'ELC ', 'MCH ', 'PLM ']) types.push('BLD ' + trade + use)
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Invalid calendar date')
  return s
}
function fieldDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT00:00:00\.000$/.test(s))
    throw Error('Invalid permit timestamp')
  return date(s.slice(0, 10))
}
function validNumber(value) {
  return (
    typeof value === 'string' && /^[A-Z0-9]+(?:[-.][A-Z0-9]+)*$/.test(value) && !/^0+$/.test(value)
  )
}
function record(rows, number) {
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    rows[0].permit_no !== number ||
    !validNumber(number) ||
    !types.includes(rows[0].type) ||
    !rows[0].issued
  )
    throw Error('Missing, ambiguous or inconsistent building permit')
  return rows[0]
}
async function query(tools, options) {
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString: options })
  if (response.status !== 200) throw Error('Richmond Permit TRAK HTTP ' + response.status)
  return response
}
export async function list({ from, to, tools, params, ...extra }) {
  if (Object.keys(params || {}).length || Object.keys(extra).length || date(from) > date(to))
    throw Error('Expected only an inclusive issue date range')
  const rows = [],
    seen = new Set()
  for (let day = Date.parse(from); day <= Date.parse(to); day += 86400000) {
    const iso = new Date(day).toISOString().slice(0, 10)
    const where = "issued='" + iso + "T00:00:00.000' AND type IN ('" + types.join("','") + "')"
    const response = await query(tools, {
      $where: [where],
      $select: ['permit_no,issued,type'],
      $order: ['permit_no'],
      $limit: ['5000'],
    })
    const records = response.json()
    if (!Array.isArray(records) || records.length >= 5000)
      throw Error('Unconfirmed daily permit result set')
    for (const r of records) {
      if (
        !validNumber(r.permit_no) ||
        fieldDate(r.issued) !== iso ||
        !types.includes(r.type) ||
        seen.has(r.permit_no)
      )
        throw Error('Unexpected or duplicate permit listing')
      seen.add(r.permit_no)
      rows.push({ request_identifier: r.permit_no, issued: r.issued })
    }
  }
  return { rows, portal_total: rows.length, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(params || {}).length ||
    Object.keys(input).sort().join() !== 'issued,request_identifier' ||
    !validNumber(input.request_identifier)
  )
    throw Error('Use the unchanged Richmond permit list row')
  fieldDate(input.issued)
  const response = await query(tools, { permit_no: [input.request_identifier] })
  const r = record(response.json(), input.request_identifier)
  if (r.issued !== input.issued) throw Error('Conflicting permit issue date')
  await tools.capture.save('permit', response)
}
