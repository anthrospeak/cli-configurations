// AGIS Division, Planning Department, City of Albuquerque. City Building Permits.
const endpoint = 'https://coageo.cabq.gov/cabqgeo/rest/services/agis/City_Building_Permits/FeatureServer/0/query'

// DateIssued is a Mountain local calendar date at midnight (06 or 07 UTC).
function issued(ms) {
  if (!Number.isSafeInteger(ms) || !/^20\d\d-\d\d-\d\dT0[67]:00:00\.000Z$/.test(new Date(ms).toISOString()))
    throw Error('Expected a Mountain midnight issue date')
  return new Date(ms).toISOString().slice(0, 10)
}

function identity(p) {
  if (!Number.isSafeInteger(p.OBJECTID) || p.OBJECTID < 1 || typeof p.PermitNumber !== 'string' ||
      !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(p.PermitNumber) || !/\d/.test(p.PermitNumber))
    throw Error('Incomplete city permit identity')
  return { request_identifier: p.PermitNumber, object_id: String(p.OBJECTID), date_issued: issued(p.DateIssued) }
}

function day(s) {
  if (typeof s !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(s) ||
      !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s)
    throw Error('Expected a calendar date')
  return Date.parse(s)
}

async function query(tools, fields) {
  const reply = await tools.http.request({ method: 'GET', url: endpoint,
    multiValueQueryString: { f: ['json'], returnGeometry: ['false'], ...fields } })
  if (reply.status !== 200 || reply.json().error) throw Error('City permit query failed')
  return reply
}

export async function list({ from, to, params, tools, ...extra }) {
  if (Object.keys(extra).length || Object.keys(params || {}).length || day(from) > day(to)) throw Error('Expected only issue dates')
  const end = new Date(day(to) + 86400000).toISOString().slice(0, 10)
  const where = ["DateIssued >= DATE '" + from + "' AND DateIssued < DATE '" + end + "'"]
  const total = (await query(tools, { where, returnCountOnly: ['true'] })).json().count
  const data = (await query(tools, { where, outFields: ['OBJECTID,PermitNumber,DateIssued'],
    orderByFields: ['OBJECTID ASC'] })).json()
  if (data.exceededTransferLimit || !Array.isArray(data.features) || total !== data.features.length)
    throw Error('Incomplete city permit list. Reduce the date range.')
  const seen = new Set()
  const rows = data.features.map(({ attributes }) => {
    const row = identity(attributes)
    if (seen.has(row.object_id) || row.date_issued < from || row.date_issued > to)
      throw Error('Duplicate or out-of-window permit')
    seen.add(row.object_id)
    return row
  })
  return { rows, portal_total: total, listed_count: rows.length }
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length || Array.isArray(input) ||
      Object.keys(input || {}).sort().join() !== 'date_issued,object_id,request_identifier' ||
      typeof input.object_id !== 'string' || !/^[1-9]\d{0,9}$/.test(input.object_id) ||
      typeof input.request_identifier !== 'string' || !/^[A-Z0-9-]+$/.test(input.request_identifier))
    throw Error('Expected only the original city permit row')
  day(input.date_issued)
  const reply = await query(tools, {
    objectIds: [input.object_id], outFields: ['*'],
    where: ["DateIssued = DATE '" + input.date_issued + "'"],
  })
  const data = reply.json()
  if (data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1)
    throw Error('Missing or ambiguous permit')
  const row = identity(data.features[0].attributes)
  if (Object.keys(row).some(key => row[key] !== input[key])) throw Error('Changed city permit')
  await tools.capture.save('permit', reply)
}
