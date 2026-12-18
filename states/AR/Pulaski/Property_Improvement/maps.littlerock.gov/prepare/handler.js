const root = 'https://maps.littlerock.gov/server/rest/services/Permits/MapServer/'
const url = (layer) => root + layer + '/query'
const day = (ms) => new Date(ms).toISOString().slice(0, 10)
const isDay = (x) =>
  typeof x === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(x) &&
  Number.isFinite(Date.parse(x)) &&
  day(Date.parse(x)) === x
const permit = (x) => typeof x === 'string' && /^\d{9}$/.test(x)
const query = (where) => ({
  where: [where],
  outFields: ['*'],
  orderByFields: ['PermitNumber,OBJECTID'],
  returnGeometry: ['false'],
  f: ['json'],
})
const byId = (id) => query("PermitNumber = '" + id + "'")
const tidy = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function local(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?)?$/.test(value) ||
    !isDay(value.slice(0, 10))
  )
    throw Error('Invalid city permit date')
  return value.slice(0, 10)
}
const types = { PLU: 'Plumbing', MEC: 'MechanicalHVAC', ELE: 'Electrical', BLD: 'GeneralBuilding' }
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete city permit query')
  const rows = new Map(),
    ids = new Set()
  for (const { attributes: a } of data.features) {
    if (!permit(a.PermitNumber) || !Number.isSafeInteger(a.OBJECTID) || ids.has(a.OBJECTID))
      throw Error('Invalid or repeated permit fee row')
    ids.add(a.OBJECTID)
    if (!rows.has(a.PermitNumber)) rows.set(a.PermitNumber, [])
    rows.get(a.PermitNumber).push(a)
  }
  return rows
}
function validate(rows, layer) {
  const a = rows[0]
  if (
    !a ||
    !Object.hasOwn(types, a.PermitType) ||
    a.Jurisdiction !== 'City of Little Rock' ||
    a.PropertyState !== 'AR' ||
    !(
      (layer === '0' && a.PermitStatus === 'Open') ||
      (layer === '1' && ['Closed', 'Voided'].includes(a.PermitStatus))
    )
  )
    throw Error('Wrong city, layer or permit type')
  const ignore = new Set(['Amount', 'FEEDESC', 'OBJECTID'])
  for (const r of rows) {
    if ([...Object.keys(a), ...Object.keys(r)].some((k) => !ignore.has(k) && a[k] !== r[k]))
      throw Error('Conflicting city permit rows')
  }
  const issued = local(a.PermitIssueDate)
  if (a.AppDate && local(a.AppDate) > issued) throw Error('Conflicting permit dates')
  return { request_identifier: a.PermitNumber, layer, issued }
}
function selected(data, layer) {
  const recordsById = records(data)
  if (recordsById.size !== 1) throw Error('Missing or conflicting permit')
  const rows = [...recordsById.values()][0]
  return { rows, row: validate(rows, layer) }
}
async function request(tools, layer, q) {
  const response = await tools.http.request({ url: url(layer), method: 'GET', multiValueQueryString: q })
  if (response.status !== 200) throw Error('City permits HTTP ' + response.status)
  return response
}
export async function list({ from, to, params, tools }) {
  if (!isDay(from) || !isDay(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Expected dates only')
  const rows = [],
    seen = new Set()
  for (let d = from; d <= to; d = day(Date.parse(d) + 86400000)) {
    const where =
      "PermitIssueDate >= '" + d + "' AND PermitIssueDate < '" + day(Date.parse(d) + 86400000) + "'"
    for (const layer of ['0', '1']) {
      const response = await request(tools, layer, query(where))
      for (const [id, group] of records(response.json())) {
        if (!Object.hasOwn(types, group[0].PermitType)) continue
        const row = validate(group, layer)
        if (row.issued !== d || seen.has(id)) throw Error('Date or layer conflict')
        rows.push(row)
        seen.add(id)
      }
    }
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {})
      .sort()
      .join(',') !== 'issued,layer,request_identifier' ||
    !permit(input.request_identifier) ||
    !['0', '1'].includes(input.layer) ||
    !isDay(input.issued)
  )
    throw Error('Expected only the original permit list row')
  const reply = await request(tools, input.layer, byId(input.request_identifier))
  const { row, rows } = selected(reply.json(), input.layer)
  if (Object.keys(row).some((k) => row[k] !== input[k])) throw Error('Permit differs from list')
  if (!/^[1-9]\d*[A-Z]?\s+\S+/i.test(tidy(rows[0].PropertyAddress)))
    throw Error('Missing permit address')
  await tools.capture.save('permit', reply)
}
