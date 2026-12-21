const url =
  'https://services.arcgis.com/s8BzdTejnTIG3ix6/arcgis/rest/services/BP_Join_CommercialCorridor/FeatureServer/0/query'
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Expected calendar date')
  return s
}
function windowFor(from, to) {
  if (date(from) > date(to)) throw Error('Reversed date range')
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  return "NewIssueDate >= DATE '" + from + "' AND NewIssueDate < DATE '" + next + "'"
}
function key(row) {
  // The City's NewIssueDate is Eastern local midnight, in milliseconds.
  const stamp = row.NewIssueDate
  if (
    !Number.isSafeInteger(stamp) ||
    stamp <= 0 ||
    ![14400000, 18000000].includes(stamp % 86400000) ||
    typeof row.PERMIT_NUM !== 'string' ||
    !/^\d{10}$/.test(row.PERMIT_NUM) ||
    !['BLDG', 'BLDC'].includes(row.PERMIT_TYPE)
  )
    throw Error('Invalid City building permit')
  return { permit_number: row.PERMIT_NUM, issued: new Date(stamp).toISOString().slice(0, 10) }
}
function filter(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,permit_number' ||
    typeof row.permit_number !== 'string' ||
    !/^\d{10}$/.test(row.permit_number)
  )
    throw Error('Expected unchanged permit list row')
  return windowFor(row.issued, row.issued) + " AND PERMIT_NUM = '" + row.permit_number + "'"
}
async function query(tools, where, fields) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      orderByFields: ['PERMIT_NUM ASC'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Permit service HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Invalid or truncated permit response. Use a smaller date range.')
  return { response, rows: data.features.map((f) => key(f.attributes)) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Dates only')
  const { rows } = await query(tools, windowFor(from, to), 'PERMIT_NUM,PERMIT_TYPE,NewIssueDate')
  if (
    rows.some((r) => r.issued < from || r.issued > to) ||
    new Set(rows.map((r) => r.permit_number)).size !== rows.length
  )
    throw Error('Duplicate or out-of-range permit')
  return rows
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  const { response, rows } = await query(tools, filter(input), '*')
  if (rows.length !== 1 || rows[0].permit_number !== input.permit_number || rows[0].issued !== input.issued)
    throw Error('Missing or conflicting permit')
  await tools.capture.save('permit', response)
}
