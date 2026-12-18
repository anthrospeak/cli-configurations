const url =
  'https://baltegis.baltimorecity.gov/mapping/rest/services/Housing/DHCD_Open_Baltimore_Datasets/FeatureServer/3/query'
const oid = 'OBJECTID'

// Case types with construction or trade permits. Exclude occupancy and zoning cases.
const scope = /^(?:(?:COM|MEC|PLM|ELE|DEM)\d{4}-\d+|(?:BCCM|BRCM)-\d{2}-\d+)$/
function day(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Invalid calendar date')
  return s
}
function issued(timestamp) {
  if (!Number.isSafeInteger(timestamp) || timestamp > Date.now())
    throw Error('Missing or invalid issue time')
  // Baltimore local midnight appears as 04:00 or 05:00 UTC.
  const local = new Date(timestamp - 4 * 3600000)
  if (local.getUTCHours() > 1 || timestamp % 3600000 !== 0) throw Error('Unexpected issue time')
  return day(local.toISOString().slice(0, 10))
}
function records(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.objectIdFieldName !== oid ||
    !Array.isArray(data.features)
  )
    throw Error('Incomplete permit query')
  return data.features.map((f) => f.attributes)
}
function selector(r) {
  if (
    !Number.isSafeInteger(r[oid]) ||
    r[oid] < 1 ||
    typeof r.CaseNumber !== 'string' ||
    !scope.test(r.CaseNumber)
  )
    throw Error('Invalid building permit identity')
  return {
    request_identifier: r.CaseNumber,
    object_id: String(r[oid]),
    issued: issued(r.IssuedDate),
  }
}
function query(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,object_id,request_identifier' ||
    typeof row.request_identifier !== 'string' ||
    !scope.test(row.request_identifier) ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.object_id)
  )
    throw Error('Expected one unchanged list entry')
  const where =
    oid +
    ' = ' +
    row.object_id +
    " AND CaseNumber = '" +
    row.request_identifier +
    "' AND IssuedDate = DATE '" +
    day(row.issued) +
    "'"
  return { where: [where], outFields: ['*'], returnGeometry: ['true'], f: ['json'] }
}
function permit(data, q) {
  const rows = records(data)
  if (rows.length !== 1) throw Error('Expected one issued building permit')
  const a = rows[0]
  const expected = query(selector(a))
  if (
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]))
  )
    throw Error('Conflicting permit identity or date')
  const block = a.prc_block_no,
    lot = a.prc_lot
  if (
    typeof a.BLOCKLOT !== 'string' ||
    !/^\d{4}[A-Z0-9 ][A-Z0-9]{3}$/.test(a.BLOCKLOT) ||
    typeof block !== 'string' ||
    typeof lot !== 'string' ||
    block.trim().padEnd(5, ' ') + lot.trim() !== a.BLOCKLOT ||
    /^0+ 000$/.test(a.BLOCKLOT)
  )
    throw Error('Missing or conflicting block and lot')
  if (
    a.ExpirationDate != null &&
    (!Number.isFinite(a.ExpirationDate) || a.ExpirationDate < a.IssuedDate)
  )
    throw Error('Conflicting expiration')
  return a
}

async function get(tools, multiValueQueryString) {
  const reply = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (reply.status !== 200) throw Error('Baltimore City permits HTTP ' + reply.status)
  return reply
}
export async function list({ from, to, params, tools, ...extra }) {
  if (Object.keys(params ?? {}).length || Object.keys(extra).length || day(from) > day(to))
    throw Error('Expected an inclusive date range only')
  const result = [],
    seen = new Set()
  for (let time = Date.parse(from); time <= Date.parse(to); time += 86400000) {
    const date = new Date(time).toISOString().slice(0, 10)
    const end = new Date(time + 86400000).toISOString().slice(0, 10)
    const reply = await get(tools, {
      where: ["IssuedDate >= DATE '" + date + "' AND IssuedDate < DATE '" + end + "'"],
      outFields: [oid + ',CaseNumber,IssuedDate'],
      orderByFields: [oid],
      returnGeometry: ['false'],
      f: ['json'],
    })
    const rows = records(reply.json())
    if (rows.length >= 2000) throw Error('Permit day may be truncated')
    for (const a of rows) {
      if (!scope.test(a.CaseNumber)) continue
      const row = selector(a)
      if (row.issued !== date || seen.has(row.object_id))
        throw Error('Duplicate or out-of-range permit')
      seen.add(row.object_id)
      result.push(row)
    }
  }
  return result
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected options')
  const q = query(input)
  const reply = await get(tools, q)
  permit(reply.json(), q)
  await tools.capture.save('permit', reply)
}
