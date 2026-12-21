const url =
  'https://bcgisdata.baltimorecountymd.gov/arcgis/rest/services/DevelopmentManagement/ActiveDevelopment/MapServer/5/query'

function day(timestamp) {
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > Date.now())
    throw Error('Invalid electrical permit timestamp')
  return new Date(timestamp).toISOString().slice(0, 10)
}

function selector(row) {
  if (
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID <= 0 ||
    typeof row.PERMITNO !== 'string' ||
    !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(row.PERMITNO)
  )
    throw Error('Invalid electrical permit identity')
  day(row.ISSDATE)
  if (row.ISSDATE % 1000) throw Error('Expected second-resolution issue date')
  return {
    request_identifier: String(row.OBJECTID),
    permit_number: row.PERMITNO,
    issue_timestamp: row.ISSDATE,
  }
}

function query(row) {
  selector(row)
  return {
    f: ['json'],
    where: [
      "OBJECTID=" + row.OBJECTID + " AND PERMITNO='" + row.PERMITNO +
      "' AND ISSDATE = TIMESTAMP '" + new Date(row.ISSDATE).toISOString().slice(0, 19).replace('T', ' ') + "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
  }
}

function record(data, q) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected a single Baltimore County electrical permit')
  const row = data.features[0].attributes
  const expected = query(row)
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k])) ||
    !/^(RESIDENTIAL|COMMERCIAL) ELECTRICAL$/.test(row.DESCRIPTION_TYPE)
  )
    throw Error('Conflicting permit or permit type')
  return row
}

async function get(tools, multiValueQueryString) {
  const reply = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (reply.status !== 200) throw Error('County GIS HTTP ' + reply.status)
  return reply
}

function calendar(date) {
  if (
    typeof date !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error('Invalid calendar date')
  return Date.parse(date)
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || calendar(from) > calendar(to))
    throw Error('Expected an inclusive date range only')
  const result = []
  const seen = new Set()
  // Layer 5 publishes UTC milliseconds. Include all issue times on the last day.
  const end = new Date(calendar(to) + 86400000).toISOString().slice(0, 10)
  for (;;) {
    const reply = await get(tools, {
      f: ['json'],
      where: ["ISSDATE >= DATE '" + from + "' AND ISSDATE < DATE '" + end + "'"],
      outFields: ['OBJECTID,PERMITNO,ISSDATE'],
      orderByFields: ['OBJECTID'],
      returnGeometry: ['false'],
      resultRecordCount: ['1000'],
      resultOffset: [String(result.length)],
    })
    const data = reply.json()
    if (data.error || !Array.isArray(data.features) ||
        (!data.features.length && data.exceededTransferLimit))
      throw Error('Incomplete electrical permit list')
    for (const { attributes: row } of data.features) {
      const value = selector(row)
      const date = day(row.ISSDATE)
      if (date < from || date > to || seen.has(row.OBJECTID))
        throw Error('Duplicate or out-of-range electrical permit')
      seen.add(row.OBJECTID)
      result.push(value)
    }
    if (!data.exceededTransferLimit) return result
  }
}

export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(params ?? {}).length ||
    Object.keys(input).sort().join() !== 'issue_timestamp,permit_number,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^[1-9]\d*$/.test(input.request_identifier)
  )
    throw Error('Expected one unmodified electrical permit list entry')
  const q = query({
    OBJECTID: Number(input.request_identifier),
    PERMITNO: input.permit_number,
    ISSDATE: input.issue_timestamp,
  })
  const reply = await get(tools, q)
  const row = record(reply.json(), q)
  if (row.ISSDATE !== input.issue_timestamp) throw Error('Changed issue date')
  await tools.capture.save('permit', reply)
}
