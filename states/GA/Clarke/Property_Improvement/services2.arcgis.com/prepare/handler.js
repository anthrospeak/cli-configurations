const base =
  'https://services2.arcgis.com/xSEULKvB31odt3XQ/arcgis/rest/services/PermitsRelationshipClass/FeatureServer/'
const layer = base + '0/query',
  table = base + '2/query'
const format = /^[A-Z]{2,8}-\d+-\d{4}$/
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
function date(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || iso(Date.parse(day)) !== day)
    throw Error('Expected a calendar date')
  return Date.parse(day)
}
function row(a) {
  if (
    !Number.isSafeInteger(a.OBJECTID_12) ||
    a.OBJECTID_12 <= 0 ||
    typeof a.PERMITNUMB !== 'string' ||
    !format.test(a.PERMITNUMB) ||
    !Number.isSafeInteger(a.ISSUEDATE) ||
    a.ISSUEDATE % 86400000 !== 0
  )
    throw Error('Invalid Clarke permit record')
  return {
    request_identifier: String(a.OBJECTID_12),
    permit_number: a.PERMITNUMB,
    issue_date: iso(a.ISSUEDATE),
  }
}
function query(where, fields = '*') {
  return { where: [where], outFields: [fields], returnGeometry: ['false'], f: ['json'] }
}
function queries(input) {
  const { request_identifier: id, permit_number: number, issue_date: day } = input
  if (
    Object.keys(input).sort().join() !== 'issue_date,permit_number,request_identifier' ||
    typeof id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(id) ||
    typeof number !== 'string' ||
    !format.test(number)
  )
    throw Error('Use a listed Clarke permit')
  date(day)
  return [
    query(
      'OBJECTID_12 = ' + id + " AND PERMITNUMB = '" + number + "' AND ISSUEDATE = DATE '" + day + "'",
    ),
    query("PERMITNUMBER = '" + number + "'"),
  ]
}
function one(body) {
  if (body.error || body.exceededTransferLimit || body.features?.length !== 1)
    throw Error('Missing or ambiguous permit')
  return body.features[0].attributes
}
function verify(a, b, input) {
  const item = row(a)
  const [year, month, day] = item.issue_date.split('-').map(Number)
  const printed = month + '/' + day + '/' + year
  if (
    Object.keys(item).some((k) => item[k] !== input[k]) ||
    !Number.isSafeInteger(b.OBJECTID) ||
    b.OBJECTID < 1 ||
    a.PERMITNUMB !== b.PERMITNUMBER ||
    a.ISSUEDATE !== b.ISSUEDATE ||
    a.DateIssue !== printed ||
    b.ISSDate !== printed ||
    typeof a.PARCEL_NO !== 'string' ||
    !/^\d{3}[A-Z0-9]{0,2} {1,4}[A-Z]?\d{3}[A-Z0-9]{0,4}$/.test(a.PARCEL_NO) ||
    !/[1-9]/.test(a.PARCEL_NO) ||
    a.PARCEL_NO !== a.PARCELNUMB ||
    a.PARCEL_NO !== b.PARCELNUMB ||
    a.NAME !== b.STATUS ||
    a.NAME_1 !== b.STATUS ||
    a.VALUE !== b.VALUE ||
    a.DESCRIPTIO?.trim() !== b.DESCRIPTION?.trim()
  )
    throw Error('Conflicting Clarke permit details')
}
async function request(tools, url, multiValueQueryString) {
  const reply = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (reply.status !== 200) throw Error('Clarke permit HTTP ' + reply.status)
  return reply
}
// List only the issued permits with sites in the published map, not
// unrelated planning applications or the duplicate display layer 1.
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || date(to) < date(from))
    throw Error('Supply only dates in order')
  const condition =
    "ISSUEDATE >= DATE '" + from + "' AND ISSUEDATE < DATE '" + iso(date(to) + 86400000) + "'"
  let last = 0
  const rows = []
  for (;;) {
    const q = query(condition + ' AND OBJECTID_12 > ' + last, 'OBJECTID_12,PERMITNUMB,ISSUEDATE')
    q.orderByFields = ['OBJECTID_12 ASC']
    const data = (await request(tools, layer, q)).json()
    if (data.error || !Array.isArray(data.features)) throw Error('Invalid permit list')
    for (const { attributes: a } of data.features) {
      const entry = row(a)
      if (a.OBJECTID_12 <= last || entry.issue_date < from || entry.issue_date > to)
        throw Error('Out-of-order or out-of-range permit')
      last = a.OBJECTID_12
      rows.push(entry)
    }
    if (!data.exceededTransferLimit) return { rows, listed_count: rows.length }
    if (!data.features.length) throw Error('Incomplete permit page')
  }
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Unexpected permit parameters')
  const [q1, q2] = queries(input)
  const map = await request(tools, layer, q1)
  const a = one(map.json())
  if (row(a).permit_number !== input.permit_number) throw Error('Wrong permit')
  const detail = await request(tools, table, q2)
  verify(a, one(detail.json()), input)
  await tools.capture.save('map', map)
  await tools.capture.save('detail', detail)
}
