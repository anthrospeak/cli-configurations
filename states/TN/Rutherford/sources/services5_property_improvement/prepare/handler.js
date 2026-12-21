const layer =
  'https://services5.arcgis.com/A5C0MR9xfkxVRwat/arcgis/rest/services/Commercial_Permits_2015_to_2024/FeatureServer/6/query'
function identity(r) {
  if (
    !Number.isSafeInteger(r?.OBJECTID) ||
    r.OBJECTID < 1 ||
    typeof r.Permit !== 'string' ||
    !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(r.Permit)
  )
    throw Error('Invalid commercial permit identifier')
  return { OBJECTID: String(r.OBJECTID), Permit: r.Permit }
}
function where(row) {
  return 'OBJECTID=' + row.OBJECTID + " AND Permit='" + row.Permit + "' AND Issued_Date IS NOT NULL"
}
function record(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Missing or ambiguous permit')
  const r = data.features[0].attributes
  identity(r)
  // Issued_Date, YearIssue and MonthIssue all store the publication's full UTC date.
  if (
    !r.Address?.trim() ||
    !Number.isSafeInteger(r.Issued_Date) ||
    r.Issued_Date <= 0 ||
    r.Issued_Date % 86400000 !== 0 ||
    [r.YearIssue, r.MonthIssue].some((x) => x != null && x !== r.Issued_Date) ||
    (r.IssueMonth != null && r.IssueMonth !== new Date(r.Issued_Date).getUTCMonth() + 1)
  )
    throw Error('Invalid permit location or inconsistent dates')
  return r
}
async function query(tools, filter, fields, extra = {}) {
  const response = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: { f: ['json'], where: [filter], outFields: [fields], ...extra },
  })
  if (response.status !== 200) throw Error('Murfreesboro permit service HTTP ' + response.status)
  const data = response.json()
  if (data.error || !Array.isArray(data.features)) throw Error('Invalid permit response')
  return { data, response }
}
function day(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s) || new Date(s).toISOString().slice(0, 10) !== s)
    throw Error('Expected calendar date')
  return Date.parse(s)
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || day(from) > day(to))
    throw Error('Only an ordered date range is accepted')
  const end = new Date(day(to) + 86400000).toISOString().slice(0, 10)
  const filter = "Issued_Date >= DATE '" + from + "' AND Issued_Date < DATE '" + end + "'"
  const rows = []
  let last = 0
  while (true) {
    const { data } = await query(tools, filter, 'OBJECTID,Permit,Issued_Date', {
      returnGeometry: ['false'],
      orderByFields: ['OBJECTID ASC'],
      resultOffset: [String(rows.length)],
      resultRecordCount: ['1000'],
    })
    for (const { attributes: r } of data.features) {
      const row = identity(r)
      if (
        r.OBJECTID <= last ||
        !Number.isSafeInteger(r.Issued_Date) ||
        r.Issued_Date < day(from) ||
        r.Issued_Date >= day(end)
      )
        throw Error('Unstable or out of range permit list')
      last = r.OBJECTID
      rows.push(row)
    }
    if (!data.exceededTransferLimit) break
    if (!data.features.length) throw Error('Incomplete permit listing')
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {}).length !== 2 ||
    typeof input.OBJECTID !== 'string' ||
    String(Number(input.OBJECTID)) !== input.OBJECTID
  )
    throw Error('Expected only an unmodified permit row')
  const row = identity({ ...input, OBJECTID: Number(input.OBJECTID) })
  const { response, data } = await query(tools, where(row), '*', {
    returnGeometry: ['true'],
    outSR: ['4326'],
  })
  if (where(identity(record(data))) !== where(row)) throw Error('Conflicting permit identifiers')
  await tools.capture.save('permit', response)
}
