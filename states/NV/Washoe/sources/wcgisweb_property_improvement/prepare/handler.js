const url =
  'https://wcgisweb.washoecounty.us/arcgis/rest/services/Assessor/AssessorPermits/MapServer/0/query'
const fields = ['OBJECTID', 'APN', 'permit_num', 'issue_dt']
function identity(a) {
  if (
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0 ||
    !Number.isInteger(a.APN) ||
    a.APN < 1 ||
    a.APN > 99999999 ||
    typeof a.permit_num !== 'string' ||
    !/^[A-Z0-9][A-Z0-9 .\/-]*$/i.test(a.permit_num) ||
    !/\d/.test(a.permit_num) ||
    !Number.isSafeInteger(a.issue_dt) ||
    a.issue_dt % 86400000 ||
    a.issue_dt <= 0 ||
    a.issue_dt > Date.now()
  )
    throw Error('Invalid issued permit identity')
  return {
    OBJECTID: String(a.OBJECTID),
    APN: String(a.APN),
    permit_num: a.permit_num,
    issue_dt: a.issue_dt,
  }
}
function permitQuery(row) {
  const where =
    'OBJECTID=' +
    row.OBJECTID +
    ' AND APN=' +
    row.APN +
    " AND permit_num='" +
    row.permit_num +
    "' AND cd='PERMIT' AND issue_dt='" +
    new Date(row.issue_dt).toISOString().slice(0, 10) +
    "'"
  return { where: [where], outFields: ['*'], returnGeometry: ['false'], f: ['json'] }
}
function permit(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Missing or ambiguous permit')
  const a = data.features[0].attributes
  identity(a)
  if (a.cd !== 'PERMIT' || !a.site?.trim() || !a.permit_dscr?.trim())
    throw Error('Missing permit description or site')
  return a
}

function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Invalid date')
  return Date.parse(s)
}
async function request(tools, multiValueQueryString) {
  const res = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (res.status !== 200) throw Error('Washoe permit HTTP ' + res.status)
  return res
}
export async function list({ from, to, tools, params, ...extra }) {
  const start = date(from),
    end = date(to) + 86400000
  if (Object.keys(extra).length || Object.keys(params ?? {}).length || start >= end)
    throw Error('Only ordered issue dates accepted')
  const until = new Date(end).toISOString().slice(0, 10)
  const filter =
    "issue_dt >= '" +
    from +
    "' AND issue_dt < '" +
    until +
    "' AND cd='PERMIT' AND site <> '   ' AND permit_num IS NOT NULL"
  const rows = []
  let last = 0
  for (;;) {
    const response = await request(tools, {
      where: [filter],
      returnGeometry: ['false'],
      outFields: [fields.join(',')],
      orderByFields: ['OBJECTID ASC'],
      resultOffset: [String(rows.length)],
      resultRecordCount: ['1000'],
      f: ['json'],
    })
    const data = response.json()
    if (data.error || !Array.isArray(data.features)) throw Error('Invalid permit listing')
    for (const feature of data.features) {
      const a = feature.attributes
      const row = identity(a)
      if (a.OBJECTID <= last || a.issue_dt < start || a.issue_dt >= end)
        throw Error('Permit out of order or outside issue dates')
      rows.push(row)
      last = a.OBJECTID
    }
    if (!data.exceededTransferLimit) break
    if (!data.features.length) throw Error('Incomplete listing')
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, tools, params }) {
  if (Object.keys(params ?? {}).length || !input || Object.keys(input).length !== fields.length)
    throw Error('Expected unmodified dated permit row')
  const row = identity({ ...input, OBJECTID: Number(input.OBJECTID), APN: Number(input.APN) })
  if (fields.some((k) => input[k] !== row[k])) throw Error('Permit row changed')
  const res = await request(tools, permitQuery(row))
  const actual = identity(permit(res.json()))
  if (fields.some((k) => input[k] !== actual[k])) throw Error('Wrong permit returned')
  await tools.capture.save('permit', res)
}
