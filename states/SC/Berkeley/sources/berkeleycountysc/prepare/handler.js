const host = 'https://berkeleycountysc.gov/permitdata/'
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s ||
    s < '2025-07-01' ||
    s > '2027-06-30'
  )
    throw Error('Expected a Berkeley FY2025 or FY2026 permit date')
  return s
}
function year(day) {
  return Number(day.slice(0, 4)) - (day.slice(5, 7) < '07' ? 1 : 0)
}
function printed(raw) {
  const m = raw
    .trim()
    .match(/^([A-Z][a-z]{2}) +(\d{1,2}) (\d{4}) +\d{1,2}:\d\d[AP]M$/)
  if (!m) throw Error('Missing or malformed permit date')
  const month =
    'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(m[1]) +
    1
  const iso =
    m[3] + '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (new Date(iso).toISOString().slice(0, 10) !== iso)
    throw Error('Invalid permit date')
  return iso
}
function parse(text) {
  // Quoted descriptions can have embedded newlines, commas and escaped quotes.
  const rows = []
  let row = [],
    field = '',
    quoted = false
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n'
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (ch === ',' || ch === '\n')) {
      row.push(field.replace(/\r$/, ''))
      field = ''
      if (ch === '\n') {
        if (row.length > 1 || row[0]) rows.push(row)
        row = []
      }
    } else field += ch
  }
  const header = rows.shift()
  // These editions advertise two trailing fields (contractor ZIP and voice)
  // which are absent from actual data rows.
  if (
    quoted ||
    header?.join(',') !==
      'PickupDate,FileDate,PermitNumber,ProjDescription,ConstType1,UseDesc,ParcelNumber,Zoning,FloodInfo,ParcelAddress,ParcelCity,ParcelState,ParcelZip,OwnerName,OwnerStreet1,OwnerStreet2,OwnerCity,OwnerState,OwnerZip,ApplicantName,ApplicantCompany,ApplicantAddress1,ApplicantAddress2,ApplicantCity,ApplicantState,ApplicantZip,ContractorsMainCompany,ContractorsMainAddress1,ContractorsMainAddress2,ContractorsMainCity,ContractorsMainState,ContractorsMainZip,ContractorsMainVoice' ||
    !rows.length ||
    rows.some((r) => ![31, 33].includes(r.length) || !r[2])
  )
    throw Error('Incomplete Berkeley building permit export')
  return rows
}
function select(rows, number, day) {
  const hits = rows.filter((r) => r[2] === number)
  if (hits.length !== 1 || printed(hits[0][0]) !== day)
    throw Error('Permit missing, repeated or changed')
  return hits[0]
}

async function download(tools, fy) {
  const response = await tools.http.get(host + 'fy' + fy + '.csv')
  if (response.status !== 200)
    throw Error('Permit export HTTP ' + response.status)
  return { response, rows: parse(response.text()) }
}
export async function list({ from, to, tools, params }) {
  if (Object.keys(params || {}).length || date(from) > date(to))
    throw Error('Expected dates only')
  const result = [],
    seen = new Set()
  for (let fy = year(from); fy <= year(to); fy++) {
    const { rows } = await download(tools, fy)
    for (const r of rows) {
      const day = printed(r[0])
      if (year(day) !== fy) throw Error('Fiscal year mismatch')
      if (day < from || day > to) continue
      if (seen.has(r[2])) throw Error('Repeated permit number')
      seen.add(r[2])
      result.push({ permit_number: r[2], pickup_date: day })
    }
  }
  return result
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'permit_number,pickup_date' ||
    Object.keys(params || {}).length ||
    typeof input.permit_number !== 'string' ||
    !/^[A-Z0-9-]{3,40}$/.test(input.permit_number)
  )
    throw Error('Expected original permit list row')
  const day = date(input.pickup_date)
  const { rows, response } = await download(tools, year(day))
  select(rows, input.permit_number, day)
  await tools.capture.save(
    'permit-' + day + '-' + input.permit_number.toLowerCase(),
    response,
  )
}
