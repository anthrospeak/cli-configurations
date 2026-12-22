// City of Berkeley's historical new building permit layer.
const url =
  'https://services1.arcgis.com/IYiCpZoSIq9lAxi8/arcgis/rest/services/New_Building_Permits_Jan15_May21/FeatureServer/0/query'
const permitPattern = /^B\d{4}-\d{5}(?:-[A-Z0-9]+)?$/
function day(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Invalid calendar day')
  return Date.parse(s)
}
async function query(tools, where, fields) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      orderByFields: ['ObjectID ASC'],
      returnGeometry: [fields === '*' ? 'true' : 'false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Berkeley permit HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit query')
  return { response, records: data.features.map((f) => f.attributes) }
}
function identifier(r) {
  if (
    !Number.isSafeInteger(r?.ObjectID) ||
    r.ObjectID < 1 ||
    typeof r.PermitNumber !== 'string' ||
    !permitPattern.test(r.PermitNumber)
  )
    throw Error('Missing Berkeley permit key')
  // Permit numbers alone need not be unique in this archive.
  return { request_identifier: String(r.ObjectID), permit_number: r.PermitNumber }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Only issue dates are accepted')
  const start = day(from),
    end = day(to) + 86400000
  if (end <= start) throw Error('Reversed date range')
  const until = new Date(end).toISOString().slice(0, 10)
  const where = "Issuance_Date >= DATE '" + from + "' AND Issuance_Date < DATE '" + until + "'"
  const { records } = await query(tools, where, 'ObjectID,PermitNumber,Issuance_Date')
  const seen = new Set()
  return records.map((r) => {
    const row = identifier(r)
    if (
      !Number.isFinite(r.Issuance_Date) ||
      r.Issuance_Date < start ||
      r.Issuance_Date >= end ||
      seen.has(row.request_identifier)
    )
      throw Error('Duplicate or out-of-range permit')
    seen.add(row.request_identifier)
    return row
  })
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Object.keys(input).length !== 2 ||
    typeof input.request_identifier !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(input.request_identifier) ||
    typeof input.permit_number !== 'string' ||
    !permitPattern.test(input.permit_number)
  )
    throw Error('Expected unchanged Berkeley list row')
  const where =
    'ObjectID=' + input.request_identifier + " AND PermitNumber='" + input.permit_number + "'"
  const { response, records } = await query(tools, where, '*')
  if (records.length !== 1) throw Error('Missing or ambiguous permit')
  const row = identifier(records[0])
  if (
    row.request_identifier !== input.request_identifier ||
    row.permit_number !== input.permit_number
  )
    throw Error('Berkeley permit mismatch')
  await tools.capture.save('permit', response)
}
