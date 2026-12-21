// QuickJS has no ZIP or zlib module. Decode only the town's published
// XLSX members and verify their lengths and CRCs before reading any cells.
function inflate(data, size) {
  const output = new Uint8Array(size)
  let pos = 0,
    offset = 0
  function bits(n) {
    if (pos + n > data.length * 8) throw Error('Short DEFLATE stream')
    let value = 0
    for (let i = 0; i < n; i++, pos++)
      value |= ((data[pos >> 3] >> (pos & 7)) & 1) << i
    return value
  }
  function tree(lengths) {
    const tables = Array.from({ length: 16 }, () => [])
    let code = 0
    for (let n = 1; n <= 15; n++) {
      code *= 2
      for (let i = 0; i < lengths.length; i++)
        if (lengths[i] === n) tables[n][code++] = i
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
        Array.from({ length: 288 }, (_, i) =>
          i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8,
        ),
      )
      dist = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const codes = Array(19).fill(0)
      const order = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
      ]
      for (let i = 0; i < nc; i++) codes[order[i]] = bits(3)
      const next = tree(codes),
        lengths = []
      while (lengths.length < nl + nd) {
        const x = next()
        if (x < 16) lengths.push(x)
        else {
          if (x === 16 && !lengths.length) throw Error('Missing repeat length')
          const n =
            x === 16 ? 3 + bits(2) : x === 17 ? 3 + bits(3) : 11 + bits(7)
          lengths.push(
            ...Array(n).fill(x === 16 ? lengths[lengths.length - 1] : 0),
          )
        }
      }
      if (lengths.length !== nl + nd || !lengths[256])
        throw Error('Invalid literal table')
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
        l === 285
          ? 258
          : l <= 264
            ? l - 254
            : 3 + ((4 + ((l - 257) & 3)) << dBits) + bits(dBits)
      const d = dist(),
        extra = (d >> 1) - 1
      if (d > 29 || l > 285) throw Error('Invalid DEFLATE symbol')
      const distance =
        d < 4 ? 1 + d : 1 + ((2 + (d & 1)) << extra) + bits(extra)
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
    throw Error('Expected permit XLSX report')
  let p = u32(end + 16)
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(p) !== 0x02014b50) throw Error('Bad ZIP entry')
    const len = u16(p + 28),
      name = Buffer.from(bytes.subarray(p + 46, p + 46 + len)).toString()
    if (
      /^xl\/worksheets\/sheet\d+\.xml$/.test(name) &&
      name !== 'xl/worksheets/sheet1.xml'
    )
      throw Error('Multiple worksheets')
    if (
      name === 'xl/sharedStrings.xml' ||
      name === 'xl/worksheets/sheet1.xml'
    ) {
      const h = u32(p + 42),
        size = u32(p + 24),
        method = u16(p + 10)
      if (
        files.has(name) ||
        size > 5000000 ||
        u32(h) !== 0x04034b50 ||
        u16(p + 8) & 1 ||
        ![0, 8].includes(method)
      )
        throw Error('Unsupported permit XLSX member')
      const start = h + 30 + u16(h + 26) + u16(h + 28)
      const data = bytes.subarray(start, start + u32(p + 20))
      const raw = method === 8 ? inflate(data, size) : data
      let crc = -1
      for (const byte of raw) {
        crc ^= byte
        for (let bit = 0; bit < 8; bit++)
          crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
      }
      if (raw.length !== size || ~crc >>> 0 !== u32(p + 16))
        throw Error('Corrupt workbook XML')
      files.set(name, Buffer.from(raw).toString())
    }
    p += 46 + len + u16(p + 30) + u16(p + 32)
  }
  if (files.size !== 2) throw Error('Missing workbook data')
  return files
}

function iso(value) {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid date')
  return value
}
function permits(bytes) {
  const files = worksheetFiles(bytes)
  const strings = []
  for (const [, node] of files
    .get('xl/sharedStrings.xml')
    .matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const text = Array.from(
      node.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g),
      (m) => m[1],
    ).join('')
    strings.push(
      text
        .replace(
          /&(amp|lt|gt|quot|apos);/g,
          (_, entity) =>
            ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity],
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
      const header = [
        'Application Description',
        'Issue Date',
        'Permit#',
        'Project',
        'Construction',
        'Use',
        'Total Area',
        'Parcel Number',
        'Zoning',
        'Subdivision',
        'Address',
        'Contractor',
      ]
      if (header.some((v, i) => r[String.fromCharCode(65 + i)] !== v))
        throw Error('Summerville permit header changed')
      continue
    }
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(r.B)
    if (!m || !permitNumber.test(r.C) || numbers.has(r.C))
      throw Error('Invalid or duplicate permit record')
    numbers.add(r.C)
    // Summerville also issues permits in Berkeley and Charleston. The town
    // sometimes zero-pads those IDs to 13 digits too. Restrict to Dorchester
    // tax-map sheets in Summerville, including the three-digit subparcel.
    const tms =
      /^(129|130|13[5-8]|14[3-6]|15[2-4]|16[0-2]|180)(\d{2})(\d{2})(\d{3})(\d{3})$/.exec(
        r.H,
      )
    if (!tms || !Object.hasOwn(types, r.D)) continue
    const parcel_id = tms.slice(1, 5).join('-') + '.' + tms[5]
    rows.push({
      permit_number: r.C,
      issue_date: iso(m[3] + '-' + m[1] + '-' + m[2]),
      parcel_id,
      fields: r,
    })
  }
  if (!rows.length || count !== (xml.match(/<row\b/g) || []).length)
    throw Error('Incomplete report')
  return rows
}
const permitNumber = /^[A-Z]+\d{2}-\d{6}$/
const types = {
  'Residential Building Permit': 'ResidentialConstruction',
  'Commercial Building Permit': 'CommercialConstruction',
  'Mechanical Permit': 'MechanicalHVAC',
  'Electrical Permit': 'Electrical',
  'Gas Permit': 'GasInstallation',
  'Plumbing Permit': 'Plumbing',
  'Fire Permit': 'FireProtectionSystem',
  'Swimming Pool Permit': 'PoolSpaInstallation',
  'Demolition Permit': 'Demolition',
  'Encroachment Permit': 'RightOfWayPermit',
  'Mobile Home Permit': 'MobileHomeRV',
}
const origin = 'https://www.summervillesc.gov'
const path = '/DocumentCenter/View/5460'
function range(url, first, last) {
  const m = /^\/Permit-list-Through-([A-Za-z]+)-(20\d{2})$/i.exec(
    url.slice((origin + path).length),
  )
  const month =
    m &&
    'january february march april may june july august september october november december'
      .split(' ')
      .indexOf(m[1].toLowerCase()) + 1
  if (
    !url.startsWith(origin + path) ||
    !month ||
    first > last ||
    first < m[2] + '-01-01' ||
    last > new Date(Date.UTC(+m[2], month, 0)).toISOString().slice(0, 10)
  )
    throw Error('Dates outside published report period')
}
function select(rows, id, day) {
  const row = rows.find((r) => r.permit_number === id)
  if (!row || row.issue_date !== day)
    throw Error('Missing or conflicting permit')
  return row
}
async function download(tools, from, to) {
  const redirect = await tools.http.get(origin + path)
  if (![301, 302, 307, 308].includes(redirect.status))
    throw Error('Expected town report redirect')
  const url = origin + redirect.headers.location.replace(/\?bidId=$/, '')
  range(url, from, to)
  const res = await tools.http.get(url)
  if (res.status !== 200) throw Error('Summerville report HTTP ' + res.status)
  return { res, rows: permits(res.body) }
}
export async function list({ from, to, tools, params, ...extra }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(extra).length ||
    typeof from !== 'string' ||
    typeof to !== 'string' ||
    iso(from) > iso(to)
  )
    throw Error('Issue dates only')
  const { rows } = await download(tools, from, to)
  return rows
    .filter((r) => r.issue_date >= from && r.issue_date <= to)
    .map(({ permit_number, issue_date }) => ({ permit_number, issue_date }))
}
export async function fetch({ input, tools, params }) {
  if (
    !input ||
    Object.keys(params ?? {}).length ||
    Object.keys(input).length !== 2 ||
    typeof input.issue_date !== 'string' ||
    typeof input.permit_number !== 'string' ||
    !permitNumber.test(input.permit_number)
  )
    throw Error('Expected one unchanged permit row')
  const day = iso(input.issue_date)
  const { rows, res } = await download(tools, day, day)
  const row = select(rows, input.permit_number, day)
  await tools.capture.save(row.permit_number.toLowerCase() + '-' + day, res)
}
