// City of Worcester, MA, Department of Inspectional Services. Public permit tables.
const base =
  'https://services1.arcgis.com/j8dqo2DJE7mVUBU1/arcgis/rest/services/'
const trades = {
  B: 'Building',
  E: 'Electrical',
  G: 'Gas',
  M: 'Mechanical',
  P: 'Plumbing',
}
function endpoint(code) {
  if (!Object.hasOwn(trades, code)) throw Error('Unexpected permit series')
  return (
    base +
    (code === 'P' ? 'Plumbings' : trades[code]) +
    '_Permits/FeatureServer/0/query'
  )
}
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid calendar date')
  return value
}
function iso(s) {
  const m = typeof s === 'string' && /^(\d{1,2})\/(\d{1,2})\/(20\d\d)$/.exec(s)
  if (!m) throw Error('Invalid permit date')
  return day(m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'))
}
function identifier(id) {
  if (typeof id !== 'string' || !/^([BEGMP])-\d{2}-\d{1,9}$/.test(id))
    throw Error('Invalid permit identifier')
  return id
}
function query(id) {
  return {
    where: ["Record__='" + identifier(id) + "'"],
    outFields: ['*'],
    f: ['json'],
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit response')
  return data.features.map((x) => x.attributes)
}
function check(r, code) {
  const id = identifier(r.Record__)
  if (id[0] !== code || r.Record_Type !== trades[code] + ' Permit')
    throw Error('Inconsistent permit series')
  return { request_identifier: id, issued: iso(r.Permit_License_Issued_Date) }
}
function permit(data, id) {
  const result = rows(data),
    r = result[0]
  if (
    result.length !== 1 ||
    check(r, id[0]).request_identifier !== id ||
    !Number.isSafeInteger(r.ObjectId) ||
    r.ObjectId <= 0
  )
    throw Error('Missing, duplicate or conflicting permit')
  return r
}
async function get(tools, code, filters) {
  const result = await tools.http.request({
    url: endpoint(code),
    method: 'GET',
    multiValueQueryString: filters,
  })
  if (result.status !== 200)
    throw Error('Worcester permits HTTP ' + result.status)
  return result
}
export async function list({ from, to, tools, params }) {
  if (Object.keys(params || {}).length || day(from) > day(to))
    throw Error('Expected only ordered dates')
  const listed = [],
    seen = new Set()
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += 86400000) {
    const date = new Date(ms).toISOString().slice(0, 10)
    const [y, m, d] = date.split('-')
    // The city stores issue dates as text. Include unpadded and padded forms.
    const values = new Set()
    for (const month of [m, Number(m)])
      for (const n of [d, Number(d)])
        values.add("'" + month + '/' + n + '/' + y + "'")
    for (const code of Object.keys(trades)) {
      const reply = await get(tools, code, {
        where: [
          'Permit_License_Issued_Date IN (' + [...values].join(',') + ')',
        ],
        outFields: ['Record__,Record_Type,Permit_License_Issued_Date'],
        orderByFields: ['Record__'],
        f: ['json'],
      })
      for (const r of rows(reply.json())) {
        const row = check(r, code)
        if (row.issued !== date || seen.has(row.request_identifier))
          throw Error('Duplicate or out-of-range permit')
        seen.add(row.request_identifier)
        listed.push(row)
      }
    }
  }
  return { rows: listed, listed_count: listed.length }
}
export async function fetch({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join(',') !== 'issued,request_identifier'
  )
    throw Error('Expected the unchanged permit row')
  const id = identifier(input.request_identifier),
    issued = day(input.issued)
  const reply = await get(tools, id[0], query(id))
  const r = permit(reply.json(), id)
  if (iso(r.Permit_License_Issued_Date) !== issued)
    throw Error('Issue date disagrees with listing')
  await tools.capture.save('permit', reply)
}
