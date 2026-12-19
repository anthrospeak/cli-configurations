// Buildstats public sample table only. Neither a county-wide feed nor an archive.
const url = 'https://buildstats.com/data/arizona/cochise-county'
function iso(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid permit date')
  return value
}
function date(value) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (20\d\d)$/.exec(value)
  if (!m) throw Error('Unexpected permit date')
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(m[1]) + 1
  return iso(m[3] + '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0'))
}
function valid(input) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'issued,parcel,permit_number' ||
    typeof input.permit_number !== 'string' ||
    !/^\d{6,12}$/.test(input.permit_number) ||
    typeof input.parcel !== 'string' ||
    !/^[1-9]\d{7}[A-Z]?$/.test(input.parcel) ||
    !iso(input.issued)
  )
    throw Error('Expected unmodified public permit listing')
}
function permits(html) {
  const matches = [
    ...html.matchAll(/<section\b[^>]*id="sample-records"[^>]*>([\s\S]*?)<\/section>/gi),
  ]
  if (matches.length !== 1 || !html.includes('Cochise County, AZ Building Permit Data'))
    throw Error('Wrong jurisdiction or sample table')
  const table = matches[0][1]
  const cell = (s) =>
    s
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
  const headings = Array.from(table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi), (m) => cell(m[1]))
  if (
    headings.join('|') !==
    'Permit #|Type|Status|Applied|Issued|Address|Parcel ID|Job value|Contractor'
  )
    throw Error('Changed permit table')
  const entries = Array.from(table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), (r) =>
    Array.from(r[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (m) => cell(m[1])),
  ).slice(1)
  if (
    !entries.length ||
    entries.length !== Number(/(\d+) real records from the file/.exec(cell(table))?.[1])
  )
    throw Error('Incomplete permit sample')
  const seen = new Set()
  return entries.map((cells) => {
    const [permit_number, type, status, applied, issued, street, parcel, value, contractor] = cells
    const row = { permit_number, issued: date(issued), parcel }
    valid(row)
    if (cells.length !== 9 || seen.has(permit_number) || date(applied) > row.issued)
      throw Error('Duplicate or conflicting permit')
    seen.add(permit_number)
    return { row, type, status, applied: date(applied), street, value, contractor }
  })
}
function select(html, input) {
  valid(input)
  const hit = permits(html).find((p) => p.row.permit_number === input.permit_number)
  if (!hit || hit.row.issued !== input.issued || hit.row.parcel !== input.parcel)
    throw Error('Permit missing or changed in public sample')
  return hit
}
async function get(tools, params) {
  if (Object.keys(params ?? {}).length) throw Error('No extra parameters')
  const response = await tools.http.get(url)
  if (response.status !== 200 || response.type !== 'text/html')
    throw Error('Permit sample HTTP ' + response.status)
  if (/sessionid|csrf|access_token|captcha/i.test(response.text()))
    throw Error('Protected response')
  return response
}
export async function list({ from, to, tools, params }) {
  if (iso(from) > iso(to)) throw Error('Reversed permit dates')
  const rows = permits((await get(tools, params)).text())
    .map((p) => p.row)
    .filter((r) => from <= r.issued && r.issued <= to)
  return { rows, portalTotal: rows.length }
}
export async function fetch({ input, params, tools }) {
  valid(input)
  const r = await get(tools, params)
  const { row } = select(r.text(), input)
  await tools.capture.save(
    'permit-' + row.permit_number + '-' + row.issued + '-' + row.parcel.toLowerCase(),
    r,
  )
}
