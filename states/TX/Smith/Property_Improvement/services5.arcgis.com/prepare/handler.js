const endpoint = 'https://services5.arcgis.com/RmXXW3PwBZGOxlSe/arcgis/rest/services/Permit_Data_With_XY/FeatureServer/0/query'
const valid = id => typeof id === 'string' && /^\d{2}-\d{5}$/.test(id)
function date(s) {
  if (typeof s !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(s) ||
      !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s)
    throw Error('Invalid permit date')
  return Date.parse(s)
}

async function query(tools, where, fields) {
  const response = await tools.http.request({
    method: 'GET', url: endpoint, multiValueQueryString: {
      where: [where], outFields: [fields], returnGeometry: ['false'], orderByFields: ['PERMIT_NO ASC'], f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Tyler permit HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Tyler permit query')
  return { response, rows: data.features.map(f => f.attributes) }
}

export async function list({ from, to, tools, params }) {
  const start = date(from), end = date(to)
  if (Object.keys(params || {}).length || start > end) throw Error('Expected issue dates only')
  const { rows } = await query(tools, "ISSUED >= DATE '" + from + "' AND ISSUED <= DATE '" + to + "'", 'PERMIT_NO,ISSUED')
  const seen = new Set()
  const records = rows.map(({ PERMIT_NO: id, ISSUED: day }) => {
    if (!valid(id) || seen.has(id) || !Number.isSafeInteger(day) || day % 86400000 || day < start || day > end)
      throw Error('Conflicting Tyler permit or issue date')
    seen.add(id)
    return { request_identifier: id, issue_date: new Date(day).toISOString().slice(0, 10) }
  })
  return { rows: records, listed_count: records.length }
}

export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier
  if (!valid(id) || Object.keys(params || {}).length ||
      Object.keys(input).sort().join() !== 'issue_date,request_identifier') throw Error('Expected unchanged Tyler list row')
  const day = date(input.issue_date)
  const { rows, response } = await query(tools, "PERMIT_NO='" + id + "' AND ISSUED=DATE '" + input.issue_date + "'", '*')
  if (rows.length !== 1 || rows[0].PERMIT_NO !== id || rows[0].ISSUED !== day)
    throw Error('Missing or conflicting Tyler permit')
  await tools.capture.save('permit', response)
}
