// QuickJS has no ZIP or zlib module. Decode only the county's weekly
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
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) || new Date(value).toISOString().slice(0, 10) !== value)
    throw Error('Invalid date')
  return value
}
const publisher = 'https://www.eldoradocounty.ca.gov'
const pathPattern = /^\/files\/assets\/county\/v\/\d+\/documents\/land-use\/permit-activity-reports\/\d{4}\/[a-z0-9._-]+\.xlsx$/i

function usDate(value) {
  const date = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(value)
  if (!date) throw Error('Expected county calendar date')
  return iso(date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0'))
}

function category(r) {
  if (r.B === 'OPUS FOR SYMBIUM USE ONLY') {
    if (/\bPV\b/.test(r.C)) return 'Solar'
    if (r.C === 'RES ESS') return 'Electrical'
  }
  if (!/^(?:ONLINE )?(?:RESIDENTIAL|COMMERCIAL|ROOF REPLACEMENT)\b/.test(r.B)) return null
  const type = r.B + ' ' + r.C
  if (/\b(?:ROOF REPLACEMENT|RE-ROOF|REROOF)\b/.test(type)) return 'Roofing'
  if (/\bSOLAR\b/.test(type)) return 'Solar'
  if (/\bELECTRICAL\b/.test(type)) return 'Electrical'
  if (/\bMECHANICAL\b/.test(type)) return 'MechanicalHVAC'
  if (/\bPLUMBING\b/.test(type)) return 'Plumbing'
  if (/\bPOOL SPA\b/.test(type)) return 'PoolSpaInstallation'
  if (/\bDEMOLITION\b/.test(type)) return 'Demolition'
  if (/\bGRADING\b/.test(type)) return 'SiteDevelopment'
  if (r.C === 'ADDITION') return 'BuildingAddition'
  if (/^(?:ONLINE )?RESIDENTIAL(?: ACCESSORY (?:DWELLING UNIT|STRUCTURE))?$/.test(r.B)) return 'ResidentialConstruction'
  return r.B === 'COMMERCIAL' ? 'CommercialConstruction' : null
}

function permits(bytes) {
  const files = worksheetFiles(bytes)
  const strings = Array.from(files.get('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g), ([, node]) =>
    Array.from(node.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g), m => m[1]).join('').trim()
      .replace(/&(amp|lt|gt|quot|apos);/g, (_, k) => ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"})[k]))
  const xml = files.get('xl/worksheets/sheet1.xml')
  const rows = [], seen = new Set()
  let count = 0
  for (const [, cells] of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    count++
    const r = {}
    for (const [, col, n, attrs, inner] of cells.matchAll(/<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const v = /^<v>(\d+)<\/v>$/.exec(inner)
      if (!v || !attrs.includes('t="s"') || Number(n) !== count || col in r || strings[+v[1]] === undefined)
        throw Error('Unexpected weekly permit cell')
      r[col] = strings[+v[1]]
    }
    if (Object.keys(r).join('') !== 'ABCDEFGHIJKLM') throw Error('Incomplete weekly permit row')
    if (count === 1) {
      if (Object.values(r).join('|') !== 'Permit Number|PERMITTYPE|PERMITSUBTYPE|DESCRIPTION|STATUS|APPLIED|APPROVED|ISSUED|FINALED|CONTRACTOR_NAME|SITE_ADDR|SITE_APN|SITE_CITY')
        throw Error('Permit report columns changed')
      continue
    }
    if (!/^\d{7,}$/.test(r.A) || seen.has(r.A)) throw Error('Missing or duplicate permit number')
    seen.add(r.A)
    // The weekly reports are grouped by APPLIED. Status alone can also
    // say ISSUED for a parcel research request without an issuance date.
    if (!r.H || !['ISSUED','FINALED'].includes(r.E) || !category(r)) continue
    const applied = usDate(r.F), issued = usDate(r.H)
    if (issued < applied || (r.I && usDate(r.I) < issued) || (r.E === 'FINALED') !== !!r.I)
      throw Error('Conflicting permit dates')
    rows.push({ permit_number: r.A, applied, issued, fields: r })
  }
  if (count < 2 || count !== (xml.match(/<row\b/g) || []).length) throw Error('Incomplete report')
  return rows
}
async function reports(tools, from, to) {
  if (iso(from) > iso(to)) throw Error('Reversed date range')
  const directory = publisher + '/Land-Use/Planning-and-Building/Building-Division/Permit-Activity-Reports'
  const page = await tools.http.get(directory)
  if (page.status !== 200) throw Error('County directory HTTP ' + page.status)
  const $ = tools.cheerio.load(page.text())
  const files = []
  for (const a of $('a[href]').toArray()) {
    const href = $(a).attr('href')
    if (!pathPattern.test(href)) continue
    const m = /^(\d\d?\/\d\d?\/\d{4})\s*[-–]\s*(\d\d?\/\d\d?\/\d{4})/.exec($(a).text().trim())
    if (!m) continue
    const start = usDate(m[1]), end = usDate(m[2])
    if (end >= from && start <= to) files.push({ start, end, url: publisher + href })
  }
  const result = new Set()
  for (let day = from; day <= to; day = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)) {
    const hits = files.filter(f => f.start <= day && f.end >= day)
    if (hits.length !== 1) throw Error('Missing or ambiguous weekly report for ' + day)
    result.add(hits[0])
  }
  return result
}

async function download(tools, file) {
  const reply = await tools.http.get(file.url)
  if (reply.status !== 200) throw Error('Weekly workbook HTTP ' + reply.status)
  const rows = permits(reply.body)
  if (rows.some(row => row.applied < file.start || row.applied > file.end))
    throw Error('Permit outside report period')
  return { reply, rows }
}

export async function list({ from, to, tools, params, ...extra }) {
  if (Object.keys(params || {}).length || Object.keys(extra).length) throw Error('Dates only')
  const output = []
  for (const file of await reports(tools, from, to)) {
    const { rows } = await download(tools, file)
    for (const { permit_number, applied, issued } of rows)
      if (applied >= from && applied <= to) output.push({ permit_number, applied, issued })
  }
  return output
}

export async function fetch({ input, tools, params }) {
  if (!input || Object.keys(params || {}).length || Object.keys(input).sort().join() !== 'applied,issued,permit_number' ||
      typeof input.permit_number !== 'string' || !/^\d{7,}$/.test(input.permit_number))
    throw Error('Expected an unchanged permit list row')
  const day = iso(input.applied)
  const [file] = await reports(tools, day, day)
  const { reply, rows } = await download(tools, file)
  const row = rows.find(r => r.permit_number === input.permit_number)
  if (!row || row.applied !== day || row.issued !== input.issued) throw Error('Permit or dates disagree')
  await tools.capture.save(row.permit_number + '-' + day + '-' + row.issued, reply)
}
