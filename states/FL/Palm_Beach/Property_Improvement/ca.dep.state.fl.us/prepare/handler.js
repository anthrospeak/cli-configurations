// Florida DEP, Coastal Construction Control Line permits. PB is the Palm Beach monument prefix.
// GIS OBJECTIDs can be reassigned on reload. The printed permit number and issue date identify a permit.
const url = 'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/COASTAL_ENV_PERM/MapServer/1/query'
const scope = "FIRST_MONUMENT_DIRDIST LIKE 'PB-%' AND STATUS = 'Issued'"
function day(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Invalid issue date')
  return Date.parse(s)
}
function windowFor(from, to) {
  if (day(from) > day(to)) throw Error('Invalid issue date range')
  const end = new Date(day(to) + 86400000).toISOString().slice(0, 10)
  return scope + " AND ISSUE_DATE >= DATE '" + from + "' AND ISSUE_DATE < DATE '" + end + "'"
}
function lookup({ request_identifier: id, issue_date: date }) {
  if (typeof id !== 'string' || !/^(?:PB\d+|-[0-9]+)(?:[ A-Z0-9.-]*)$/.test(id) || id.trim() !== id)
    throw Error('Expected a listed DEP permit number')
  return windowFor(date, date) + " AND PERMIT_NUM = '" + id + "'"
}
function identity(a) {
  if (
    a.STATUS !== 'Issued' ||
    !/^PB-\d+\b/.test(a.FIRST_MONUMENT_DIRDIST) ||
    !Number.isSafeInteger(a.ISSUE_DATE)
  )
    throw Error('Missing or conflicting Palm Beach permit evidence')
  const row = {
    request_identifier: a.PERMIT_NUM,
    issue_date: new Date(a.ISSUE_DATE).toISOString().slice(0, 10),
  }
  lookup(row)
  return row
}
function single(data, where) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected exactly one issued coastal permit')
  const a = data.features[0].attributes
  if (lookup(identity(a)) !== where) throw Error('Conflicting permit number or date')
  return a
}
async function query(tools, where, fields, extra = {}) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
      ...extra,
    },
  })
  if (response.status !== 200) throw Error('DEP HTTP ' + response.status)
  const data = response.json()
  if (data.error || !Array.isArray(data.features)) throw Error('Invalid coastal permit query')
  return { data, response }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Dates only')
  const window = windowFor(from, to)
  const rows = [],
    seen = new Set()
  let last = 0
  for (;;) {
    const { data } = await query(
      tools,
      window + ' AND OBJECTID > ' + last,
      'OBJECTID,PERMIT_NUM,STATUS,FIRST_MONUMENT_DIRDIST,ISSUE_DATE',
      { orderByFields: ['OBJECTID ASC'] },
    )
    for (const { attributes: a } of data.features) {
      const row = identity(a)
      const key = lookup(row)
      if (
        !Number.isSafeInteger(a.OBJECTID) ||
        a.OBJECTID <= last ||
        row.issue_date < from ||
        row.issue_date > to ||
        seen.has(key)
      )
        throw Error('Duplicate, unordered or out-of-range coastal permit')
      last = a.OBJECTID
      seen.add(key)
      rows.push(row)
    }
    if (!data.exceededTransferLimit) return { rows, listed_count: rows.length }
    if (!data.features.length) throw Error('Truncated permit results')
  }
}
export async function fetch({ input, params, tools }) {
  if (!input || Object.keys(input).length !== 2 || Object.keys(params || {}).length)
    throw Error('Pass an unchanged DEP list row')
  const where = lookup(input)
  const { data, response } = await query(tools, where, '*')
  single(data, where)
  await tools.capture.save('permit', response)
}
