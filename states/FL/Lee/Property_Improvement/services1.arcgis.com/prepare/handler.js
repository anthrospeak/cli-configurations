const url =
  'https://services1.arcgis.com/MZl3VrkZJOk1VhY4/arcgis/rest/services/Building_Permits/FeatureServer/0/query'
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
// The service timestamps are UTC, with America/New_York as its preferred zone.
// Use Eastern calendar boundaries, including the 23 and 25 hour days.
function midnight(day) {
  if (typeof day !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(day) || iso(Date.parse(day)) !== day)
    throw Error('Invalid issue date')
  const year = +day.slice(0, 4)
  if (year < 2007) throw Error('Use dates since 2007')
  const sunday = (month) => {
    const d = Date.UTC(year, month, 1)
    return d + ((7 - new Date(d).getUTCDay()) % 7) * 86400000
  }
  const date = Date.parse(day)
  return date + 3600000 * (date > sunday(2) + 7 * 86400000 && date <= sunday(10) ? 4 : 5)
}
function localDay(ms) {
  if (!Number.isSafeInteger(ms)) throw Error('Invalid permit timestamp')
  const day = iso(ms)
  return ms < midnight(day) ? iso(ms - 86400000) : day
}
function bounds(day) {
  const sql = (ms) =>
    "TIMESTAMP '" + new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + "'"
  return (
    'ISSUEDATE >= ' +
    sql(midnight(day)) +
    ' AND ISSUEDATE < ' +
    sql(midnight(iso(Date.parse(day) + 86400000)))
  )
}
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,permit_id,permit_number' ||
    typeof row.permit_number !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.-]{2,45}$/.test(row.permit_number) ||
    typeof row.permit_id !== 'string' ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.permit_id)
  )
    throw Error('Use an unchanged Cape Coral permit list row')
  return (
    "PMPERMITID='" +
    row.permit_id +
    "' AND PERMITNUMBER='" +
    row.permit_number +
    "' AND " +
    bounds(row.issued)
  )
}
function key(r) {
  const row = {
    permit_id: r.PMPERMITID,
    permit_number: r.PERMITNUMBER,
    issued: localDay(r.ISSUEDATE),
  }
  selector(row)
  return row
}
function query(where, listing = false) {
  return {
    where: [where],
    outFields: [listing ? 'PMPERMITID,PERMITNUMBER,ISSUEDATE,Confidential' : '*'],
    returnGeometry: ['false'],
    orderByFields: ['OBJECTID ASC'],
    f: ['json'],
  }
}
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit response')
  return data.features.map((f) => f.attributes)
}
async function request(tools, where, listing) {
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(where, listing),
  })
  if (reply.status !== 200) throw Error('Permit query HTTP ' + reply.status)
  return { reply, rows: records(reply.json()) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || midnight(from) > midnight(to))
    throw Error('Inclusive dates only')
  const result = [],
    seen = new Set()
  for (let d = from; d <= to; d = iso(Date.parse(d) + 86400000)) {
    const { rows } = await request(tools, bounds(d), true)
    for (const r of rows) {
      if (r.Confidential && !/^(N|NO|0|FALSE)$/i.test(r.Confidential)) continue
      const row = key(r)
      if (row.issued !== d) throw Error('Permit outside requested date')
      if (seen.has(row.permit_id)) throw Error('Ambiguous permit ID')
      result.push(row)
      seen.add(row.permit_id)
    }
  }
  return result
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Unexpected permit parameters')
  const where = selector(input)
  const { reply, rows } = await request(tools, where, false)
  if (
    rows.length !== 1 ||
    selector(key(rows[0])) !== where ||
    (rows[0].Confidential && !/^(N|NO|0|FALSE)$/i.test(rows[0].Confidential))
  )
    throw Error('Missing, restricted or conflicting permit')
  await tools.capture.save('permit', reply)
}
