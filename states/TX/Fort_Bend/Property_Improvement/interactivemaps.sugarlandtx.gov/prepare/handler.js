// City of Sugar Land, Planning / Permits layer. The public map's OBJECTIDs
// can change when it refreshes. Use the city's permit number instead.
const endpoint = 'https://interactivemaps.sugarlandtx.gov/512/rest/services/Planning/Permits/MapServer/0/query'
const valid = value => typeof value === 'string' && /^[A-Z0-9]+(?:[ -][A-Z0-9]+)+$/.test(value) && /[1-9]/.test(value)
const day = ms => new Date(ms).toISOString().slice(0, 10)

async function query(tools, where, fields) {
  const url = endpoint + '?where=' + encodeURIComponent(where).replace(/'/g, '%27') +
    '&outFields=' + fields + '&returnGeometry=false&f=json'
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Sugar Land permits HTTP ' + response.status)
  const data = response.json()
  if (data.error || !Array.isArray(data.features) || data.exceededTransferLimit)
    throw Error('Failed or truncated Sugar Land permit query')
  return { response, records: data.features.map(f => f.attributes) }
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('List by issue dates only')
  const rows = []
  const seen = new Set()
  for (let date = from; date <= to;) {
    const next = day(Date.parse(date + 'T00:00:00Z') + 86400000)
    const { records } = await query(tools, "ISSUEDATE >= DATE '" + date + "' AND ISSUEDATE < DATE '" + next + "'", 'PERMITNUMBER,ISSUEDATE')
    for (const { PERMITNUMBER: id, ISSUEDATE: issued } of records) {
      if (!valid(id) || !Number.isInteger(issued) || day(issued) !== date || seen.has(id))
        throw Error('Missing, duplicate or conflicting permit in daily list')
      seen.add(id)
      rows.push({ permit_number: id })
    }
    date = next
  }
  return rows
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length || !input || Object.keys(input).length !== 1 || !valid(input.permit_number))
    throw Error('Expected one Sugar Land permit_number from list')
  const { records, response } = await query(tools, "PERMITNUMBER = '" + input.permit_number + "'", '*')
  if (records.length !== 1 || records[0].PERMITNUMBER !== input.permit_number || !Number.isInteger(records[0].ISSUEDATE))
    throw Error('Missing, ambiguous or incorrect Sugar Land permit')
  await tools.capture.save('permit', response)
}
