// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Bad zlib header')
  let pos = 16
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page')
    const i = pos >> 3,
      offset = pos & 7
    pos += n
    return ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) & ((1 << n) - 1)
  }
  function tree(lengths) {
    const codes = []
    let code = 0
    for (let len = 1; len <= 15; len++) {
      const table = []
      lengths.forEach((v, i) => {
        if (v === len) table[code++] = i
      })
      codes[len] = table
      code *= 2
    }
    return () => {
      let n = 0
      for (let i = 1; i <= 15; i++) {
        n = n * 2 + bits(1)
        if (codes[i][n] !== undefined) return codes[i][n]
      }
      throw Error('Invalid PDF Huffman code')
    }
  }
  const out = []
  function append(c) {
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized statement page')
    out.push(c)
  }
  let final
  do {
    final = bits(1)
    const type = bits(2)
    if (type === 3) throw Error('Reserved block type')
    if (!type) {
      pos = (pos + 7) & ~7
      let n = bits(16)
      if (bits(16) !== 65535 - n) throw Error('Stored block length')
      while (n--) append(bits(8))
      continue
    }
    let literal, distance
    if (type === 1) {
      literal = tree(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)))
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const sizes = []
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(0, nc))
        sizes[i] = bits(3)
      const symbol = tree(sizes),
        lengths = []
      while (lengths.length < nl + nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          const n = k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7)
          for (let i = 0; i < n; i++) lengths.push(k === 16 ? lengths[lengths.length - 1] : 0)
        }
      }
      literal = tree(lengths.slice(0, nl))
      distance = tree(lengths.slice(nl))
    }
    for (;;) {
      const k = literal()
      if (k === 256) break
      if (k < 256) {
        append(k)
        continue
      }
      if (k > 285) throw Error('Invalid length')
      const size =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163,
          195, 227, 258,
        ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      for (let i = 0; i < size; i++) append(out[out.length - back])
    }
  } while (!final)
  let a = 1,
    b = 0
  for (const c of out) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a) throw Error('Page checksum failed')
  return binary(out)
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// The Document Center assigns opaque, non-sequential IDs. Only published,
// verified report editions are supported. Never accept a file or URL as input.
const origin = 'https://www.randolphcountync.gov/DocumentCenter/View/'
const editions = {
  '2024-08': '4187/08_August_2024-PDF',
  '2024-09': '4268/09_September_2024-PDF',
  '2025-01': '4647/01_January_2025-PDF',
}
const clean = (v) => v.replace(/\s+/g, ' ').trim()
function date(v) {
  if (typeof v !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(v) || new Date(v).toISOString().slice(0, 10) !== v)
    throw Error('Invalid permit date')
  return v
}
function report(bytes, month) {
  const pdf = binary(bytes)
  const [year, m] = month.split('-').map(Number)
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate()
  const heading =
    'PROPERTY DEVELOPMENT SYSTEM BUILDING PERMITS This report contains permits with a permit issued date from ' +
    m +
    '/1/' +
    year +
    ' to ' +
    m +
    '/' +
    last +
    '/' +
    year +
    '.'
  const pages = [...pdf.matchAll(/\/Contents (\d+) 0 R/g)]
  if (
    !pdf.startsWith('%PDF-1.7') ||
    !pdf.trimEnd().endsWith('%%EOF') ||
    !pages.length ||
    pages.length !== Number(/\/Count (\d+)\/Kids/.exec(pdf)?.[1]) ||
    pages.length !== pdf.match(/\/Type\/Page\b/g)?.length
  )
    throw Error('Incomplete permit report')
  const streams = new Map()
  for (const stream of pdf.matchAll(
    /^(\d+) 0 obj\r?\n<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r?\n/gm,
  )) {
    const start = stream.index + stream[0].length,
      end = start + Number(stream[2])
    if (streams.has(stream[1]) || !/^\s*endstream/.test(pdf.slice(end, end + 20)))
      throw Error('Bad PDF stream')
    streams.set(stream[1], bytes.slice(start, end))
  }
  const rows = [],
    seen = new Set()
  for (const [index, [, ref]] of pages.entries()) {
    if (!streams.has(ref)) throw Error('Missing permit page')
    const text = inflate(streams.get(ref))
    const cells = []
    for (const [, x, y, block] of text.matchAll(
      /q ([.0-9]+) ([.0-9]+) [0-9.]+ [0-9.]+ re W n\r?\n(BT [\s\S]*?)\r?\nQ/g,
    )) {
      const lines = [...block.matchAll(/\(((?:\\.|[^\\()])*)\) Tj/g)].map((v) =>
        clean(v[1].replace(/\\([()\\])/g, '$1')),
      )
      if (!lines.length || lines.length !== block.match(/ Tj/g)?.length)
        throw Error('Unsupported report text')
      cells.push({ x, y, lines, v: clean(lines.join(' ')) })
    }
    if (
      !cells.some((c) => c.v === heading) ||
      !cells.some((c) => c.v === 'Page: ' + (index + 1) + ' of ' + pages.length)
    )
      throw Error('Wrong period or page')
    const columns = ['17.81', '145.056', '250.989', '363.499', '514.41', '637.411']
    const data = cells.filter((c) => columns.includes(c.x))
    if (
      data
        .slice(0, 6)
        .map((c) => c.v)
        .join('|') !==
        'Permit Number|Permit Type|Status - Status Date|Applicant Name or Contractor Name|Applicant or Contractor Address|Service Address' ||
      (data.length - 6) % 19 ||
      data.length < 25
    )
      throw Error('Changed report layout')
    for (let i = 6; i < data.length; i += 19) {
      const row = data.slice(i, i + 19)
      const id = row[0].v
      if (
        !/^20\d\d-\d{8}$/.test(id) ||
        seen.has(id) ||
        row[1].v !== 'BUILDING PERMIT' ||
        columns.some((x, j) => row[j].x !== x || row[j].y !== row[0].y) ||
        row[6].x !== columns[0] ||
        !row[6].v.startsWith('PIN:')
      )
        throw Error('Ambiguous permit row')
      seen.add(id)
      const status =
        /^Permit (Issued|Canceled) on (\d{1,2})\/(\d{1,2})\/(20\d\d)(?:, Permit Completed on (\d{1,2})\/(\d{1,2})\/(20\d\d))?$/.exec(
          row[2].v,
        )
      if (!status) throw Error('Unrecognized status date')
      // A cancellation date does not establish the issue day.
      if (status[1] !== 'Issued') continue
      const day = date(status[4] + '-' + status[2].padStart(2, '0') + '-' + status[3].padStart(2, '0'))
      if (!day.startsWith(month)) throw Error('Issue date outside report')
      const facts = {}
      for (let j = 7; j < 19; j += 2) {
        if (
          row[j].x !== columns[2] ||
          row[j + 1].x !== columns[3] ||
          row[j].y !== row[j + 1].y ||
          Object.hasOwn(facts, row[j].v)
        )
          throw Error('Ambiguous work details')
        facts[row[j].v] = row[j + 1].v
      }
      if (
        Object.keys(facts).sort().join('|') !==
        'CLASS OF WORK:|CONSTRUCTION VALUE:|TOTAL HEATED AREA:|TOTAL UNHEATED AREA:|TYPE OF STRUCTURE:|TYPE OF USE:'
      )
        throw Error('Unknown work fields')
      const close = status[7]
        ? date(status[7] + '-' + status[5].padStart(2, '0') + '-' + status[6].padStart(2, '0'))
        : null
      if (close && close < day) throw Error('Permit closed before issue')
      rows.push({ id, day, close, site: row[5].lines, description: row[6].v, facts, page: index + 1 })
    }
  }
  return rows
}
async function read(tools, month) {
  if (!editions[month]) throw Error('No verified Randolph monthly report for ' + month)
  const url = origin + editions[month]
  const r = await tools.http.get(url)
  if (r.status !== 200) throw Error('Permit report HTTP ' + r.status)
  return { response: r, records: report(r.body, month) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || date(from) > date(to)) throw Error('Dates only')
  const rows = [],
    ids = new Set()
  for (let month = from.slice(0, 7); month <= to.slice(0, 7); ) {
    const { records } = await read(tools, month)
    for (const { id, day } of records) {
      if (day < from || day > to) continue
      if (ids.has(id)) throw Error('Repeated permit')
      ids.add(id)
      rows.push({ request_identifier: id, date: day })
    }
    const next = new Date(month + '-01')
    next.setUTCMonth(next.getUTCMonth() + 1)
    month = next.toISOString().slice(0, 7)
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'date,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^20\d\d-\d{8}$/.test(input.request_identifier)
  )
    throw Error('Expected an unchanged permit row')
  const { response, records } = await read(tools, date(input.date).slice(0, 7))
  if (!records.some((r) => r.id === input.request_identifier && r.day === input.date))
    throw Error('Permit missing or date conflict')
  await tools.capture.save('report', response)
}
