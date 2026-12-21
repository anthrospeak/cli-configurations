const base = 'https://www.palmcoast.gov/building/'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function valid(d) {
  return (
    typeof d === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(d) &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d
  )
}
function date(s) {
  const m = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(s)
  const d = m && [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  if (!valid(d)) throw Error('Invalid permit date')
  return d
}
function parse(csv) {
  const [header, ...lines] = csv
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split(/\r?\n/)
  if (
    header !==
    'Permit Number,Address,Permit Type,Status,Date Issued,Applicant Name,Applicant Type,Owner,Job Value,Parcel Number,DBA'
  )
    throw Error('Expected Palm Coast permit export')
  return [...new Set(lines)].map((line) => {
    if (!/^"(?:[^"]|"")*"(?:,"(?:[^"]|"")*"){10}$/.test(line))
      throw Error('Malformed permit export')
    const [id, address, type, status, issued, applicant, role, owner, value, parcel, dba] =
      Array.from(line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g), (m) =>
        clean(m[1].replaceAll('""', '"')),
      )
    if (!/^\d{10}$/.test(id)) throw Error('Invalid permit number')
    return {
      id,
      address,
      type,
      status,
      issued: date(issued),
      applicant,
      role,
      owner,
      value,
      parcel,
      dba,
    }
  })
}
const byNumber = (id) => 'SearchType=PermitByPermitNumber&PermitNumber=' + id
function one(csv) {
  const rows = parse(csv)
  if (rows.length !== 1) throw Error('Expected one permit')
  return rows[0]
}
async function report(tools, body, listing = false) {
  const res = await tools.http.request({
    url: base + 'exportpermits',
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  if (listing && res.status === 400 && res.text().trim() === 'No permit results to export.')
    return null
  if (res.status !== 200) throw Error('Permit export HTTP ' + res.status)
  return res
}
export async function list({ from, to, params = {}, tools }) {
  if (Object.keys(params).length || !valid(from) || !valid(to) || from > to)
    throw Error('Supply only inclusive issue dates')
  const rows = [],
    seen = new Set()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10)
    const result = await report(
      tools,
      'SearchType=PermitByDateRange&DateFrom=' + day + '&DateTo=' + day + '&DateToSearch=ISSUED',
      true,
    )
    if (!result) continue
    for (const { id, issued } of parse(result.text())) {
      if (seen.has(id) || issued !== day) throw Error('Duplicate or out-of-range permit')
      seen.add(id)
      rows.push({ request_identifier: id, issued })
    }
  }
  return { rows, portal_total: rows.length, listed_count: rows.length }
}
export async function fetch({ input, params = {}, tools }) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'issued,request_identifier' ||
    Object.keys(params).length ||
    typeof input.request_identifier !== 'string' ||
    !/^\d{10}$/.test(input.request_identifier) ||
    !valid(input.issued)
  )
    throw Error('Expected unchanged permit row')
  const id = input.request_identifier
  const index = await report(tools, byNumber(id))
  const r = one(index.text())
  if (r.id !== id || r.issued !== input.issued) throw Error('Permit or issue date changed')
  const detail = await tools.http.request({ url: base + 'details/' + id, method: 'GET' })
  if (
    detail.status !== 200 ||
    !detail.text().includes('>Permit #' + id + '</h1>') ||
    /__RequestVerificationToken|sessionid=|access_token=/i.test(detail.text())
  )
    throw Error('Invalid public permit detail')
  await tools.capture.save('permit', index)
  await tools.capture.save('detail', detail)
}
