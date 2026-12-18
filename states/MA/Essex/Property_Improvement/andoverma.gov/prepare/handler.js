// Andover, MA Archive Center, Building Permits Issued (AMID 70).
const url = 'https://andoverma.gov/ArchiveCenter/ViewFile/Item/'
const archives = { 2025: '2638', 2026: '2866' }
function calendar(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s ||
    !archives[s.slice(0, 4)]
  )
    throw Error('Expected an available Andover archive date')
  return s
}
function parse(text, year) {
  // Quoted descriptions can include commas, line breaks and doubled quotes.
  const table = []
  let row = [],
    field = '',
    quoted = false,
    closed = false
  const csv = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  for (let i = 0; i <= csv.length; i++) {
    const c = csv[i] ?? '\n'
    if (quoted) {
      if (c !== '"') field += c
      else if (csv[i + 1] === '"') {
        i++
        field += '"'
      } else {
        quoted = false
        closed = true
      }
    } else if (c === ',' || c === '\n') {
      row.push(field)
      field = ''
      closed = false
      if (c === '\n') {
        if (row.length !== 1 || row[0] !== '') table.push(row)
        row = []
      }
    } else if (closed) throw Error('Malformed quoted CSV field')
    else if (c === '"' && !field) quoted = true
    else field += c
  }
  const header = table.shift()
  if (
    quoted ||
    header?.join('|') !==
      'Record #|Record Type|Permit For|Project Cost|Total Paid|Owner Name|Building Type|Occupancy Type|Mbl|Street No|Street Name|Unit|Work Description|Permit/License Issued Date'
  )
    throw Error('Unexpected Andover archive')
  const records = new Map()
  for (const fields of table) {
    const id = fields[0]
    if (
      fields.length !== header.length ||
      !/^([A-Z0-9]+-)*[A-Z0-9]+$/.test(id) ||
      fields[1].trim() !== 'Building Permit' ||
      !fields[13].startsWith(year + '-') ||
      !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [AP]M$/.test(fields[13])
    )
      throw Error('Invalid issued permit row')
    calendar(fields[13].slice(0, 10))
    const value = Object.fromEntries(header.map((key, i) => [key, fields[i]]))
    if (
      records.has(id) &&
      JSON.stringify(records.get(id)) !== JSON.stringify(value)
    )
      throw Error('Conflicting Andover permit numbers')
    records.set(id, value)
  }
  if (!records.size) throw Error('Empty annual archive')
  return records
}
const issued = (r) => r['Permit/License Issued Date'].slice(0, 10)
async function load(tools, year) {
  const reply = await tools.http.request({
    url: url + archives[year],
    method: 'GET',
  })
  if (reply.status !== 200) throw Error('Andover archive HTTP ' + reply.status)
  return { reply, records: parse(reply.text(), year) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || calendar(from) > calendar(to))
    throw Error('Only ordered dates are accepted')
  const rows = []
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    const { records } = await load(tools, String(y))
    const last = [...records.values()].map(issued).sort().at(-1)
    if (y === 2026 && to > last)
      throw Error(
        'Requested dates exceed published year-to-date permits through ' + last,
      )
    for (const [request_identifier, r] of records) {
      const date = issued(r)
      if (date >= from && date <= to)
        rows.push({ request_identifier, issued: date })
    }
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join(',') !== 'issued,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^([A-Z0-9]+-)*[A-Z0-9]+$/.test(input.request_identifier)
  )
    throw Error('Expected an unchanged Andover permit row')
  const { reply, records } = await load(
    tools,
    calendar(input.issued).slice(0, 4),
  )
  const r = records.get(input.request_identifier)
  if (!r || issued(r) !== input.issued)
    throw Error('Missing or conflicting permit')
  await tools.capture.save('archive', reply)
}
