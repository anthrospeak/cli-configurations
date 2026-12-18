// San José building permits. Each layer assigns its own enterprise ID.
// Folder RSN and permit number identify the same permit across layers.
const base =
  'https://geo.sanjoseca.gov/server/rest/services/PLN/PLN_Geocortex_Public_PRD/MapServer/'
const layerByCode = { PBAC: 341, PBEX: 342, PBTH: 340 }
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid issue date')
  return Date.parse(value)
}
function layerOf(row) {
  const id = row?.request_identifier
  if (
    typeof id !== 'string' ||
    !/^PLN-(PBAC|PBEX|PBTH)-\d+$/.test(id) ||
    typeof row.folder_rsn !== 'string' ||
    !/^\d{1,20}$/.test(row.folder_rsn) ||
    typeof row.permit_number !== 'string' ||
    !/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(row.permit_number)
  )
    throw Error('Invalid San Jose permit identifiers')
  return layerByCode[id.split('-')[1]]
}
function key(p) {
  return { request_identifier: p.ENTERPRISEID, folder_rsn: p.FOLDERRSN, permit_number: p.FOLDERNUM }
}
async function query(tools, layer, where, fields) {
  const response = await tools.http.request({
    method: 'GET',
    url: base + layer + '/query',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Permit query HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit query')
  return { response, rows: data.features.map((f) => f.attributes) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Only issue dates are accepted')
  const start = day(from),
    end = day(to) + 86400000
  if (start >= end) throw Error('Reversed date range')
  const records = new Map()
  for (let t = start; t < end; t += 86400000) {
    const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
    const where =
      "ISSUEDATE >= DATE '" + iso(t) + "' AND ISSUEDATE < DATE '" + iso(t + 86400000) + "'"
    // Prefer the status-specific publication to its duplicate in Recent.
    for (const layer of [341, 342, 340]) {
      const { rows } = await query(
        tools,
        layer,
        where,
        'ENTERPRISEID,FOLDERRSN,FOLDERNUM,ISSUEDATE,APN,ADDRESS',
      )
      for (const p of rows) {
        const item = key(p)
        if (
          layerOf(item) !== layer ||
          !Number.isSafeInteger(p.ISSUEDATE) ||
          p.ISSUEDATE < t ||
          p.ISSUEDATE >= t + 86400000
        )
          throw Error('Unexpected permit layer or issue date')
        const old = records.get(item.folder_rsn)
        if (old) {
          if (
            layer !== 340 ||
            old.recent ||
            ['FOLDERNUM', 'ISSUEDATE', 'APN', 'ADDRESS'].some((k) => old.p[k] !== p[k])
          )
            throw Error('Conflicting or duplicate permit')
          old.recent = true
        } else records.set(item.folder_rsn, { item, p, recent: layer === 340 })
      }
    }
  }
  return Array.from(records.values(), (r) => r.item)
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length || !input || Object.keys(input).length !== 3)
    throw Error('Expected unchanged permit list row')
  const layer = layerOf(input)
  const where =
    "ENTERPRISEID='" +
    input.request_identifier +
    "' AND FOLDERRSN='" +
    input.folder_rsn +
    "' AND FOLDERNUM='" +
    input.permit_number +
    "'"
  const { response, rows } = await query(tools, layer, where, '*')
  if (rows.length !== 1 || Object.entries(key(rows[0])).some(([k, v]) => v !== input[k]))
    throw Error('Missing or mismatched permit')
  await tools.capture.save('permit', response)
}
