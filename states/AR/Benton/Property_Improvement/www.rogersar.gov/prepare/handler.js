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
      literal = tree(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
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
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
          163, 195, 227, 258,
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
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
    throw Error('Page checksum failed')
  return binary(out)
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// Rogers' report exporter uses embedded one-byte TrueType fonts and a ToUnicode
// map per font. Read text at the original coordinates, in page-tree order.
function pages(bytes) {
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete report')
  const objects = new Map()
  for (const m of pdf.matchAll(/^(\d+) 0 obj\s*\n([\s\S]*?)^endobj/gm)) {
    if (objects.has(m[1])) throw Error('Ambiguous PDF object')
    objects.set(m[1], m[2])
  }
  function stream(id) {
    const obj = objects.get(id)
    const len = Number(obj.match(/\/Length (\d+)/)?.[1])
    const m = /stream\r?\n/.exec(obj)
    if (!m || !len || !obj.includes('/FlateDecode')) throw Error('Unexpected report compression')
    const pos = m.index + m[0].length
    return inflate(Uint8Array.from(obj.slice(pos, pos + len), (c) => c.charCodeAt(0)))
  }
  const fonts = new Map()
  function cmap(id) {
    if (!fonts.has(id)) {
      const map = {}
      const table = stream(objects.get(id).match(/\/ToUnicode (\d+) 0 R/)[1])
      for (const [, start, end, ch] of table.matchAll(/<([\da-f]{2})> <([\da-f]{2})> <([\da-f]{4})>/gi))
        for (let i = parseInt(start, 16); i <= parseInt(end, 16); i++)
          map[i] = String.fromCharCode(parseInt(ch, 16) + i - parseInt(start, 16))
      fonts.set(id, map)
    }
    return fonts.get(id)
  }
  const root = [...objects.values()].find((o) => o.includes('/Type /Pages'))
  const ids = [...root.match(/\/Kids\s*\[([^\]]+)\]/)[1].matchAll(/(\d+) 0 R/g)]
  if (!ids.length || ids.length !== Number(root.match(/\/Count (\d+)/)[1]))
    throw Error('Incomplete page tree')
  return ids.map(([, id]) => {
    const page = objects.get(id)
    const resources = objects.get(page.match(/\/Resources (\d+) 0 R/)[1])
    const fm = {}
    for (const [, key, ref] of resources.match(/\/Font\s*<<([^>]+)>>/)[1].matchAll(/\/(\w+) (\d+) 0 R/g))
      fm[key] = cmap(ref)
    const content = stream(page.match(/\/Contents\s*\[\s*(\d+) 0 R\s*\]/)[1])
    let x, y, font
    const cells = []
    for (const line of content.split(/\r?\n/)) {
      const args = line.trim().split(/\s+/)
      const op = args.pop()
      if (op === 'Tm') {
        x = +args[4]
        y = +args[5]
      }
      if (op === 'Td') {
        x += +args[0]
        y += +args[1]
      }
      if (op === 'Tf') font = fm[args[0].slice(1)]
      if (op !== 'Tj' && op !== 'TJ') continue
      let text = ''
      for (const [, s] of line.matchAll(/\(((?:\\.|[^\\()])*)\)/g)) {
        const raw = s.replace(/\\([0-7]{1,3}|.)/g, (_, v) =>
          /^[0-7]/.test(v) ? String.fromCharCode(parseInt(v, 8)) : v,
        )
        for (const c of raw) {
          const letter = font[c.charCodeAt(0)]
          if (letter === undefined) throw Error('Unmapped report glyph')
          text += letter
        }
      }
      const prev = cells.at(-1)
      if (prev && Math.abs(prev.x - x) < 0.01 && Math.abs(prev.y - y) < 0.01) prev.text += text
      else cells.push({ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, text })
    }
    return cells.filter((c) => c.text.trim())
  })
}
const origin = 'https://www.rogersar.gov'
const route =
  /^\/DocumentCenter\/View\/\d+\/Weekly-Report---([A-Za-z]+)-(\d{1,2})-(?:([A-Za-z]+)-)?(\d{1,2})-(\d{4})$/
const permit = /^[A-Z]{2,6}\d{2}-\d{3,6}$/
const day = (ms) => new Date(ms).toISOString().slice(0, 10)
function date(text) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text)
  if (!m) throw Error('Missing report date')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (day(Date.parse(iso)) !== iso) throw Error('Bad date')
  return iso
}
function week(path) {
  const [, a, d, b, e, y] = route.exec(path)
  const month = (s) =>
    'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(s.slice(0, 3).toLowerCase())
  const m = month(a),
    n = b ? month(b) : m
  const start = Date.UTC(Number(y) - (m > n ? 1 : 0), m, +d)
  const end = Date.UTC(+y, n, +e)
  if (m < 0 || n < 0 || end - start !== 4 * 86400000 || new Date(start).getUTCDay() !== 1)
    throw Error('Unexpected report week')
  return [day(start - 86400000), day(end + 86400000)]
}
function report(bytes, path) {
  const pp = pages(bytes)
  const [from, to] = week(path)
  const first = pp[0].map((c) => c.text.trim())
  const dates = first.indexOf('Date Range (Issued Date)')
  if (
    !first.includes('Building Permit Details') ||
    !first.includes('City of Rogers') ||
    dates < 0 ||
    date(first[dates + 1]) !== from ||
    date(first[dates + 3]) !== to
  )
    throw Error('Wrong Rogers report')
  const rows = []
  const unique = new Set()
  pp.forEach((cells, i) => {
    if (
      !cells.some((c) => c.text === 'Page ' + (i + 1) + ' of ' + pp.length) ||
      !cells.some((c) => c.text === 'Fees Due' && c.x === 574.2)
    )
      throw Error('Unexpected permit report layout')
    for (const id of cells.filter((c) => c.x === 18 && permit.test(c.text))) {
      const read = (left, right, dy = 0) =>
        cells
          .filter((c) => c.x >= left && c.x < right && Math.abs(c.y - id.y + dy) < 0.1)
          .sort((a, b) => a.x - b.x)
          .map((c) => c.text)
          .join('')
          .trim()
      const address = read(100, 312)
      const type = read(18, 312, 24)
      const issued = date(read(700, 780))
      const due = read(540, 620)
      const parties = cells
        .filter((c) => c.x >= 312 && c.x < 460 && id.y - c.y >= 0 && id.y - c.y < 22)
        .sort((a, b) => b.y - a.y || a.x - b.x)
        .map((c) => c.text)
        .join('')
        .trim()
      if (!type || issued < from || issued > to || unique.has(id.text) || !/^\$[\d,]+\.\d\d$/.test(due))
        throw Error('Ambiguous or incomplete permit row ' + id.text)
      unique.add(id.text)
      rows.push({
        number: id.text,
        address,
        type,
        issued,
        parties,
        fee: Number(due.slice(1).replace(/,/g, '')),
      })
    }
  })
  const total = pp.at(-1).find((c) => c.text.trim() === 'Total Number of Permits')
  const count = pp.at(-1).filter((c) => c.x > 300 && c.x < 355 && Math.abs(c.y - total?.y) < 1)
  if (count.length !== 1 || Number(count[0].text) !== rows.length)
    throw Error('Permit count disagrees with report')
  return rows
}
// Business licenses and plan reviews do not evidence a construction permit.
function construction(row) {
  return (
    /^(?:Residential|Commercial) /.test(row.type) && !/Plan Review|License|Registration/i.test(row.type)
  )
}
async function get(tools, path) {
  const reply = await tools.http.get(origin + path)
  if (reply.status !== 200) throw Error('Rogers HTTP ' + reply.status)
  return reply
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    [from, to].some(
      (s) => typeof s !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(s) || day(Date.parse(s)) !== s,
    ) ||
    from > to
  )
    throw Error('Expected dates only')
  const index = await get(tools, '/794/Weekly-Monthly-Reports')
  const paths = new Set(
    [...index.text().matchAll(/href="(\/DocumentCenter\/View\/[^"]*Weekly-Report[^"]*)"/gi)]
      .map((m) => m[1])
      .filter((p) => route.test(p)),
  )
  const weeks = new Map()
  for (const path of paths) {
    const [start, end] = week(path)
    if (start > to || end < from) continue
    if (weeks.has(start)) throw Error('Ambiguous report week')
    weeks.set(start, path)
  }
  const rows = []
  const seen = new Set()
  for (
    let t = Date.parse(from) - new Date(from).getUTCDay() * 86400000;
    t <= Date.parse(to);
    t += 7 * 86400000
  ) {
    const path = weeks.get(day(t))
    if (!path) throw Error('Missing published weekly report for ' + day(t))
    for (const r of report((await get(tools, path)).body, path)) {
      if (r.issued < from || r.issued > to || !construction(r)) continue
      if (seen.has(r.number)) throw Error('Repeated permit')
      seen.add(r.number)
      rows.push({ request_identifier: r.number, report: path })
    }
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {})
      .sort()
      .join(',') !== 'report,request_identifier' ||
    typeof input.report !== 'string' ||
    !route.test(input.report) ||
    typeof input.request_identifier !== 'string' ||
    !permit.test(input.request_identifier)
  )
    throw Error('Expected only the original permit list row')
  const pdf = await get(tools, input.report)
  const row = report(pdf.body, input.report).find((r) => r.number === input.request_identifier)
  if (!row || !construction(row) || !row.address)
    throw Error('Missing issued construction permit or address')
  await tools.capture.save('report', pdf)
}
