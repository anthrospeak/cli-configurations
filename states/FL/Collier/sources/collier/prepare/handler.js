// QuickJS has no ZIP or zlib module. Decode only the county's monthly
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
    throw Error('Expected monthly XLSX report')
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
        size > 10000000 ||
        u32(h) !== 0x04034b50 ||
        u16(p + 8) & 1 ||
        ![0, 8].includes(method)
      )
        throw Error('Unsupported monthly XLSX member')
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
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid date')
  return value
}
function permits(bytes, month) {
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

  const header =
    'Permit Number|Declared Value|Building Type|Permit Class|Permit Type Desc|Permit Status|Site Address|Property ID|Date Issued|Date Applied|Total SF|Total Units|Const Type|Owner Name|City|State|Zip|Contractor Type|License Number|Contractor Name|City 1|State 1|Zip 1'
  let count = 0
  for (const [, index, cells] of xml.matchAll(/<row r="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (+index !== ++count) throw Error('Unexpected row sequence')
    if (!cells) continue
    const r = {}
    for (const [, col, n, attrs, inner] of cells.matchAll(
      /<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      if (!inner) continue
      const v = inner.match(/^<v>([^<]*)<\/v>$/)
      if (!v || n !== index || col in r) throw Error('Unexpected permit cell')
      r[col] = attrs.includes('t="s"') ? strings[+v[1]] : v[1]
      if (r[col] === undefined) throw Error('Bad shared string')
    }
    if (count === 2) {
      if ([...'ABCDEFGHIJKLMNOPQRSTUVW'].map((k) => r[k]).join('|') !== header)
        throw Error('Unexpected issued permit columns')
      continue
    }
    if (!Object.keys(r).length) continue
    if (count < 3 || !permitPattern.test(r.A) || !r.E) throw Error('Unexpected permit row')
    const day = excelDay(r.I)
    if (!day.startsWith(month + '-')) throw Error('Issue date outside report month')
    // Revisions reuse the original permit number. They are not new permits.
    if (/^Revision\b/i.test(r.E) || r.E === 'Certificate of Use') continue
    if (numbers.has(r.A)) throw Error('Duplicate original permit')
    numbers.add(r.A)
    rows.push({ permit_number: r.A, issue_date: day, fields: r })
  }
  if (
    !rows.length ||
    count !== (xml.match(/<row\b/g) || []).length ||
    !xml.includes('ref="A1:W' + count + '"')
  )
    throw Error('Incomplete issued permit sheet')
  return rows
}
function excelDay(value) {
  if (!/^\d{5}(?:\.\d+)?$/.test(value)) throw Error('Expected Excel date')
  return new Date((Math.floor(Number(value)) - 25569) * 86400000).toISOString().slice(0, 10)
}
const publisher = 'https://www.collier.gov'
const permitPattern = /^PR[A-Z]{2,3}\d{11}$/
const pathPattern =
  /^\/files\/content\/county\/v\/\d+\/business-resources\/building-permits-construction\/meetings-advisory-boards-reports\/monthly-building-permit-reports\/(\d{4})-(\d{1,2})-issued(?:-permits)?\.xlsx$/i
function fileMonth(path) {
  const parts = pathPattern.exec(path)
  return parts && parts[1] + '-' + parts[2].padStart(2, '0')
}

const directory =
  publisher +
  '/Business-Resources/Building-Permits-Construction/Meetings-Advisory-Boards-Reports/Monthly-Building-Permit-Reports'
async function reports(tools, from, to) {
  if (iso(from) > iso(to)) throw Error('Reversed date range')
  const index = await tools.http.get(directory)
  if (index.status !== 200) throw Error('County report directory HTTP ' + index.status)
  const $ = tools.cheerio.load(index.text())
  const files = []
  const cursor = new Date(from.slice(0, 7) + '-01')
  while (cursor.toISOString().slice(0, 7) <= to.slice(0, 7)) {
    const month = cursor.toISOString().slice(0, 7)

    const hrefs = $('a[href]')
      .toArray()
      .map((a) => $(a).attr('href'))
      .filter((path) => fileMonth(path) === month)
    if (hrefs.length !== 1) throw Error('Missing or ambiguous permit report for ' + month)
    files.push({ month, url: publisher + hrefs[0] })
    cursor.setUTCMonth(cursor.getUTCMonth() + 1)
  }
  return files
}

async function download(tools, file) {
  const reply = await tools.http.get(file.url)
  if (reply.status !== 200) throw Error('County report HTTP ' + reply.status)
  return { reply, rows: permits(reply.body, file.month) }
}

export async function list({ from, to, tools, params, ...extra }) {
  if (Object.keys(params || {}).length || Object.keys(extra).length) throw Error('Date range only')
  const out = []
  for (const file of await reports(tools, from, to)) {
    const { rows } = await download(tools, file)
    for (const { permit_number, issue_date } of rows)
      if (issue_date >= from && issue_date <= to) out.push({ permit_number, issue_date })
  }
  return out
}

export async function fetch({ input, tools, params }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(params || {}).length ||
    Object.keys(input).length !== 2 ||
    Object.keys(input).sort().join(',') !== 'issue_date,permit_number' ||
    typeof input.permit_number !== 'string' ||
    !permitPattern.test(input.permit_number)
  )
    throw Error('Expected an unchanged permit list row')
  const day = iso(input.issue_date)
  const [file] = await reports(tools, day, day)
  const { reply, rows } = await download(tools, file)
  const selected = rows.find((r) => r.permit_number === input.permit_number)
  if (!selected || selected.issue_date !== day) throw Error('Permit and issue date disagree')
  await tools.capture.save(selected.permit_number.toLowerCase() + '-' + day, reply)
}
