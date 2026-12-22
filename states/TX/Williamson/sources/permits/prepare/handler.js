// WCAD Building Permits repeats the same permit across ad hoc tax years.
// Return one source identity and capture every version together at fetch.
const endpoint = 'https://data.wcad.org/resource/fqhf-gyjx.json'
const day = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  new Date(s).toISOString().slice(0, 10) === s

function listed(row) {
  if (typeof row.permitid !== 'string' || !/^\d+$/.test(row.permitid) ||
      typeof row.permitnumber !== 'string' || !row.permitnumber.trim() ||
      !day(row.issuedate?.slice(0, 10))) throw Error('Incomplete WCAD permit identity')
  return { request_identifier: row.permitid, issuedate: row.issuedate, permitnumber: row.permitnumber }
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !day(from) || !day(to) || from > to)
    throw Error('Expected only permit issue dates')
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const filter = "issuedate >= '" + from + "' AND issuedate < '" + next +
    "' AND permitnumber IS NOT NULL AND permitid IS NOT NULL"
  const reply = await tools.http.get(endpoint + '?$select=permitid,issuedate,permitnumber&$where=' +
    encodeURIComponent(filter) + '&$order=permitid&$limit=10001')
  if (reply.status !== 200) throw Error('Permit search HTTP ' + reply.status)
  const rows = reply.json()
  if (!Array.isArray(rows) || rows.length > 10000) throw Error('Narrow the issue dates')
  const permits = new Map()
  for (const row of rows) {
    const item = listed(row)
    const date = item.issuedate.slice(0, 10)
    if (date < from || date > to || (permits.has(row.permitid) &&
        JSON.stringify(permits.get(row.permitid)) !== JSON.stringify(item)))
      throw Error('Conflicting WCAD permit identity')
    permits.set(row.permitid, item)
  }
  return [...permits.values()]
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length ||
      Object.keys(input).sort().join() !== 'issuedate,permitnumber,request_identifier' ||
      typeof input.request_identifier !== 'string' || !/^\d+$/.test(input.request_identifier) ||
      typeof input.permitnumber !== 'string' || typeof input.issuedate !== 'string' ||
      !day(input.issuedate.slice(0, 10))) throw Error('Expected unchanged WCAD permit list row')
  const reply = await tools.http.get(endpoint + '?permitid=' + input.request_identifier)
  if (reply.status !== 200) throw Error('Permit HTTP ' + reply.status)
  const rows = reply.json()
  if (!Array.isArray(rows) || !rows.length || rows.length >= 1000 ||
      rows.some(r => Object.entries(listed(r)).some(([k, v]) => v !== input[k])))
    throw Error('Missing, ambiguous or changed permit')
  await tools.capture.save('permit', reply)
}
