// QuickJS has no ZIP or zlib module. Decode only the county's small weekly
// XLSX members and verify their lengths and CRCs before reading any cells.
function inflate(data, size) {
  const output = new Uint8Array(size)
  let pos = 0,
    offset = 0
  function bits(n) {
    if (pos + n > data.length * 8) throw Error('Short DEFLATE stream')
    let value = 0
    for (let i = 0; i < n; i++, pos++) value |= ((data[pos >> 3] >> (pos & 7)) & 1) << i
    return value
  }
  function tree(lengths) {
    const tables = Array.from({ length: 16 }, () => [])
    let code = 0
    for (let n = 1; n <= 15; n++) {
      code *= 2
      for (let i = 0; i < lengths.length; i++) if (lengths[i] === n) tables[n][code++] = i
      if (code > 1 << n) throw Error('Invalid Huffman tree')
    }
    return () => {
      let k = 0
      for (let n = 1; n <= 15; n++) {
        k = 2 * k + bits(1)
        if (tables[n][k] !== undefined) return tables[n][k]
      }
      throw Error('Unknown Huffman code')
    }
  }
  function put(byte) {
    if (offset >= size) throw Error('Oversized worksheet')
    output[offset++] = byte
  }
  let last
  do {
    last = bits(1)
    const kind = bits(2)
    if (kind === 3) throw Error('Reserved DEFLATE block')
    if (kind === 0) {
      pos = (pos + 7) & ~7
      const n = bits(16)
      if (bits(16) !== (n ^ 65535)) throw Error('Corrupt block length')
      for (let i = 0; i < n; i++) put(bits(8))
      continue
    }
    let lit, dist
    if (kind === 1) {
      lit = tree(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
      dist = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const codes = Array(19).fill(0)
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
      for (let i = 0; i < nc; i++) codes[order[i]] = bits(3)
      const next = tree(codes),
        lengths = []
      while (lengths.length < nl + nd) {
        const x = next()
        if (x < 16) lengths.push(x)
        else {
          if (x === 16 && !lengths.length) throw Error('Missing repeat length')
          const n = x === 16 ? 3 + bits(2) : x === 17 ? 3 + bits(3) : 11 + bits(7)
          lengths.push(...Array(n).fill(x === 16 ? lengths[lengths.length - 1] : 0))
        }
      }
      if (lengths.length !== nl + nd || !lengths[256]) throw Error('Invalid literal table')
      lit = tree(lengths.slice(0, nl))
      dist = tree(lengths.slice(nl))
    }
    for (;;) {
      const l = lit()
      if (l < 256) {
        put(l)
        continue
      }
      if (l === 256) break
      const dBits = Math.max(0, ((l - 257) >> 2) - 1)
      const length =
        l === 285 ? 258 : l <= 264 ? l - 254 : 3 + ((4 + ((l - 257) & 3)) << dBits) + bits(dBits)
      const d = dist(),
        extra = (d >> 1) - 1
      if (d > 29 || l > 285) throw Error('Invalid DEFLATE symbol')
      const distance = d < 4 ? 1 + d : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      if (distance > offset) throw Error('Invalid worksheet back-reference')
      for (let n = 0; n < length; n++) put(output[offset - distance])
    }
  } while (!last)
  if (offset !== size || Math.ceil(pos / 8) !== data.length)
    throw Error('Incorrect worksheet length')
  return output
}

function worksheetFiles(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const u16 = (i) => view.getUint16(i, true),
    u32 = (i) => view.getUint32(i, true)
  const end = bytes.length - 22,
    files = new Map()
  if (end < 0 || u32(end) !== 0x06054b50 || u16(end + 10) > 80)
    throw Error('Expected weekly XLSX report')
  let p = u32(end + 16)
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(p) !== 0x02014b50) throw Error('Bad ZIP entry')
    const len = u16(p + 28),
      name = Buffer.from(bytes.subarray(p + 46, p + 46 + len)).toString()
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name) && name !== 'xl/worksheets/sheet1.xml')
      throw Error('Multiple worksheets')
    if (name === 'xl/sharedStrings.xml' || name === 'xl/worksheets/sheet1.xml') {
      const h = u32(p + 42),
        size = u32(p + 24),
        method = u16(p + 10)
      if (
        files.has(name) ||
        size > 3000000 ||
        u32(h) !== 0x04034b50 ||
        u16(p + 8) & 1 ||
        ![0, 8].includes(method)
      )
        throw Error('Unsupported weekly XLSX member')
      const start = h + 30 + u16(h + 26) + u16(h + 28)
      const data = bytes.subarray(start, start + u32(p + 20))
      const raw = method === 8 ? inflate(data, size) : data
      let crc = -1
      for (const byte of raw) {
        crc ^= byte
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
      }
      if (raw.length !== size || ~crc >>> 0 !== u32(p + 16)) throw Error('Corrupt workbook XML')
      files.set(name, Buffer.from(raw).toString())
    }
    p += 46 + len + u16(p + 30) + u16(p + 32)
  }
  if (files.size !== 2) throw Error('Missing workbook data')
  return files
}

function iso(value) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value) || new Date(value).toISOString().slice(0, 10) !== value)
    throw Error('Invalid date')
  return value
}
function permits(bytes) {
  const files = worksheetFiles(bytes)
  const strings = []
  for (const [, node] of files.get('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const text = Array.from(node.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g), (m) => m[1]).join('')
    strings.push(
      text
        .replace(
          /&(amp|lt|gt|quot|apos);/g,
          (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity],
        )
        .trim(),
    )
  }
  const xml = files.get('xl/worksheets/sheet1.xml')
  const rows = [],
    numbers = new Set()
  let count = 0
  for (const [, cells] of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const r = {}
    count++
    for (const [, col, n, attrs, inner] of cells.matchAll(
      /<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      if (!inner) continue
      const v = inner.match(/^<v>([^<]*)<\/v>$/)
      if (!v || +n !== count || col in r) throw Error('Unexpected permit cell')
      r[col] = attrs.includes('t="s"') ? strings[+v[1]] : v[1]
    }
    if (count === 1) {
      // O-Q are the job site. E-G and J-L belong to applicant and owner.
      const headers = {
        A: 'Issue Date',
        B: 'Permit Number',
        M: 'Development Type',
        N: 'Detail Description',
        O: 'Property Address',
        P: 'City',
        Q: 'Zip',
      }
      if (Object.keys(headers).some((k) => r[k] !== headers[k]))
        throw Error('Permit columns changed')
      continue
    }
    if (!Object.keys(r).length) continue
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(r.A)
    if (!m || !/^SP-\d+-\d{2}$/.test(r.B) || numbers.has(r.B))
      throw Error('Invalid or duplicate structure permit')
    numbers.add(r.B)
    rows.push({ permit_number: r.B, issue_date: iso(m[3] + '-' + m[1] + '-' + m[2]), fields: r })
  }
  if (!rows.length || count !== (xml.match(/<row\b/g) || []).length)
    throw Error('Incomplete permit sheet')
  return rows
}
const county = 'https://www.mctx.org/'
const reports =
  county + 'departments/departments_d_-_f/environmental_health/permitting/weekly_permit_list.php'
const publisher = 'https://cms1files.revize.com/montgomerycountytx/'

function week(file) {
  const m = /^B(\d{1,2})-(\d{1,2})TO(\d{1,2})-(\d{1,2})\.xlsx\?t=(20\d\d)\d{8,14}$/i.exec(file)
  if (!m) throw Error('Unrecognized weekly structure report')
  const start = m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  const end = m[3].padStart(2, '0') + '-' + m[4].padStart(2, '0')
  const published = file.split('?t=')[1]
  const month = published.slice(4, 6)
  const year = Number(m[5]) - (end.slice(0, 2) > month ? 1 : 0)
  return {
    file,
    first: iso(year - (start > end ? 1 : 0) + '-' + start),
    last: iso(year + '-' + end),
  }
}
function checkSheet(report, bytes) {
  const rows = permits(bytes)
  if (rows.some((x) => x.issue_date < report.first || x.issue_date > report.last))
    throw Error('Permit issued outside report dates')
  return rows
}
// The directory identifies the published weekly reports. Only the county's
// own XLSX download (served by its CMS via HTTP redirect) supplies record data.
async function reportsFor(tools, from, to) {
  if (iso(from) > iso(to)) throw Error('Reversed date range')
  const index = await tools.http.get(reports)
  if (index.status !== 200) throw Error('Permit directory HTTP ' + index.status)
  const html = index.text()
  if (!/<\/html\s*>\s*$/i.test(html)) throw Error('Incomplete county permit directory')
  const weeks = []
  let listed = 0
  for (const [, href] of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    if (!/(?:^|\/)B\d[^/]*\.xlsx?(?:[?#]|$)/i.test(href)) continue
    const link = /^https:\/\/www\.mctx\.org\/(B\d[^"/]+\.xlsx\?t=\d+)$/i.exec(href)
    if (!link) throw Error('Unrecognized structure permit link')
    const w = week(link[1])
    if (w.first > w.last || Date.parse(w.last) - Date.parse(w.first) > 6 * 86400000)
      throw Error('Invalid structure report interval')
    listed++
    if (w.first <= to && w.last >= from) weeks.push(w)
  }
  // A complete directory can lag issuance. An unrecognized directory is a failure.
  if (!listed) throw Error('No recognizable weekly structure permit reports')
  const days = (Date.parse(to) - Date.parse(from)) / 86400000
  if (days > 60) throw Error('Range exceeds weekly report window')
  for (let i = 0; i <= days; i++) {
    const day = new Date(Date.parse(from) + i * 86400000)
    const date = day.toISOString().slice(0, 10)
    if (weeks.filter((w) => w.first <= date && w.last >= date).length > 1)
      throw Error('Overlapping weekly report on ' + date)
  }
  return weeks
}
async function download(tools, w) {
  const redirect = await tools.http.get(county + w.file)
  if (
    ![301, 302, 307, 308].includes(redirect.status) ||
    redirect.headers.location !== publisher + w.file
  )
    throw Error('Unexpected permit download redirect')
  const res = await tools.http.get(redirect.headers.location)
  if (res.status !== 200) throw Error('County permit download HTTP ' + res.status)
  return { res, rows: checkSheet(w, res.body) }
}
export async function list({ from, to, tools, params, ...extra }) {
  if (Object.keys(params || {}).length || Object.keys(extra).length) throw Error('Date range only')
  const out = [],
    seen = new Set()
  for (const w of await reportsFor(tools, from, to)) {
    const { rows } = await download(tools, w)
    for (const { permit_number, issue_date } of rows) {
      if (issue_date < from || issue_date > to) continue
      if (seen.has(permit_number)) throw Error('Duplicate permit number')
      seen.add(permit_number)
      out.push({ permit_number, issue_date })
    }
  }
  return out
}
export async function fetch({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Object.keys(input).length !== 2 ||
    typeof input.issue_date !== 'string' ||
    typeof input.permit_number !== 'string' ||
    !/^SP-\d+-\d{2}$/.test(input.permit_number)
  )
    throw Error('Expected one unchanged list row')
  const date = iso(input.issue_date)
  const weeks = await reportsFor(tools, date, date)
  if (weeks.length !== 1) throw Error('Ambiguous report')
  const { res, rows } = await download(tools, weeks[0])
  const row = rows.find((x) => x.permit_number === input.permit_number)
  if (!row || row.issue_date !== date) throw Error('No matching permit on issue date')
  await tools.capture.save(row.permit_number.toLowerCase() + '-' + row.issue_date, res)
}
