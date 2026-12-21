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

// Davidson's PDF exporter centers cells within each column. Some reports
// position a whole row in one TJ array. Read the embedded font metrics and
// text adjustments rather than splitting address and owner names on spaces.
function pages(bytes) {
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete permit PDF')
  const objects = new Map()
  for (const [, id, obj] of pdf.matchAll(/^(\d+) 0 obj\s*\n([\s\S]*?)^endobj/gm)) {
    if (objects.has(id)) throw Error('Ambiguous PDF object')
    objects.set(id, obj)
  }
  function stream(id) {
    const o = objects.get(id),
      m = /stream\r?\n/.exec(o),
      len = Number(o.match(/\/Length (\d+)/)?.[1])
    if (!m || !len) throw Error('Missing PDF stream')
    const pos = m.index + m[0].length,
      data = o.slice(pos, pos + len)
    return o.includes('/FlateDecode') ? inflate(Uint8Array.from(data, (c) => c.charCodeAt(0))) : data
  }
  const refs = (s) => [...s.matchAll(/(\d+) 0 R/g)].map((m) => m[1])
  const root = [...objects.values()].find((o) => o.includes('/Type /Pages'))
  const kids = refs(root.match(/\/Kids\s*\[([^\]]+)\]/)[1])
  if (!kids.length || kids.length !== Number(root.match(/\/Count (\d+)/)[1]))
    throw Error('Incomplete page tree')
  return kids.map((id) => {
    const page = objects.get(id)
    const resources = objects.get(page.match(/\/Resources (\d+) 0 R/)[1])
    const fonts = {}
    for (const [, key, ref] of resources
      .match(/\/Font\s*<<([^>]+)>>/)[1]
      .matchAll(/\/(\w+) (\d+) 0 R/g)) {
      const font = objects.get(ref)
      const cmap = stream(font.match(/\/ToUnicode (\d+) 0 R/)[1])
      const widths = objects
        .get(font.match(/\/W (\d+) 0 R/)[1])
        .match(/\d+/g)
        .map(Number)
      const chars = {},
        advance = {}
      for (const [, src, dest] of cmap
        .match(/beginbfchar([\s\S]*?)endbfchar/)[1]
        .matchAll(/<([a-f\d]{4})>\s*<([a-f\d]{4})>/gi))
        chars[parseInt(src, 16)] = String.fromCharCode(parseInt(dest, 16))
      for (let i = 0; i < widths.length; i += 3)
        for (let k = widths[i]; k <= widths[i + 1]; k++) advance[k] = widths[i + 2]
      fonts[key] = { chars, advance }
    }
    const content = refs(page.match(/\/Contents\s*\[([^\]]+)\]/)[1])
      .map(stream)
      .join('\n')
    const rows = []
    for (const [, block] of content.matchAll(/\bBT\s+([\s\S]*?)\s+ET\b/g)) {
      const [, key, size] = block.match(/\/(F\d+) ([\d.]+) Tf/)
      const [, xs, ys] = block.match(/-1 ([.\d]+) ([.\d]+) Tm/)
      const { chars, advance } = fonts[key]
      let x = +xs,
        start = x,
        text = ''
      function flush() {
        if (!text.trim()) return
        if (!rows.length || Math.abs(rows.at(-1).y - Number(ys)) > 1.1)
          rows.push({ y: Number(ys), cells: [] })
        rows.at(-1).cells.push({ x: (start + x) / 2, v: text.trim() })
        text = ''
      }
      const array = block.match(/\[([^\]]*)\]\s*TJ/)[1]
      for (const [, code, dist] of array.matchAll(/<([\da-f]{4})>|(-?[\d.]+)/gi)) {
        if (code) {
          const g = parseInt(code, 16)
          if (!chars[g] || !advance[g]) throw Error('Unsupported PDF character')
          if (!text) start = x
          text += chars[g]
          x += (advance[g] * size) / 1000
        } else {
          if (+dist < -300) flush()
          x -= (Number(dist) * size) / 1000
        }
      }
      flush()
    }
    return rows
  })
}

const origin = 'https://www.co.davidson.nc.us'
const index = '/863/Permits-Issued-Monthly-Report'
const months =
  'January February March April May June July August September October November December'.split(' ')
const kinds = ['Residential', 'Commercial']
function period(path) {
  const match = /^\/DocumentCenter\/View\/\d+\/([a-zA-Z0-9-]+)$/.exec(path)
  if (!match) return
  const [a, b] = match[1].split('---')
  const category = kinds.includes(a) ? a : b
  const [month, year] = (category === a ? b : a)?.split('-') || []
  if (!kinds.includes(category) || !months.includes(month) || !/^20\d\d$/.test(year)) return
  if (![category + '---' + month + '-' + year, month + '-' + year + '---' + category].includes(match[1]))
    return
  return { category, month: year + '-' + String(months.indexOf(month) + 1).padStart(2, '0') }
}
function date(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid permit calendar date')
  return value
}
function report(bytes, path) {
  const { category, month } = period(path)
  const rows = pages(bytes).flat()
  const headers = rows.shift().cells
  const res = category === 'Residential'
  const labels = res
    ? [
        'Record #',
        'Completion Date',
        'Applicant Name',
        'Full Address',
        'Mbl',
        'Owner Name',
        'Contractor Company Name',
        'Type of Structure',
        'Total Building Valuation',
        'Total Construction Cost',
      ]
    : [
        'Record #',
        'Completion Date',
        'Mbl',
        'Location',
        'Owner Name',
        'Company Name as Appears on License',
        'Building Type',
        'Total Project Value',
        'Total Building Valuation',
      ]
  if (!rows.length || headers.map((c) => c.v).join('|') !== labels.join('|'))
    throw Error('Unrecognized Davidson permit columns')
  const ids = new Set()
  return rows.map(({ cells }) => {
    const row = {}
    for (const { x, v } of cells) {
      const col = headers.filter((h) => Math.abs(x - h.x) < 5)
      if (col.length !== 1 || row[col[0].v]) throw Error('Ambiguous permit cell')
      row[col[0].v] = v
    }
    const number = row['Record #']
    const m = /^(\d{1,2})\/(\d{1,2})\/(20\d\d)$/.exec(row['Completion Date'])
    if (!m || !/^B-\d\d-\d+$/.test(number) || ids.has(number)) throw Error('Missing or ambiguous permit')
    ids.add(number)
    const day = date(m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'))
    if (!day.startsWith(month)) throw Error('Report month and date disagree')
    return {
      request_identifier: number,
      date: day,
      category,
      address: row['Full Address'] || row.Location,
      parcel: row.Mbl,
      work: row['Type of Structure'] || row['Building Type'] || '',
      contractor: row['Contractor Company Name'] || row['Company Name as Appears on License'],
    }
  })
}

async function reports(tools) {
  const r = await tools.http.get(origin + index)
  if (r.status !== 200) throw Error('Permit directory HTTP ' + r.status)
  const $ = tools.cheerio.load(r.text())
  const paths = new Map()
  for (const a of $('a[href*="/DocumentCenter/View/"]').toArray()) {
    const path = $(a).attr('href'),
      p = period(path)
    if (!p) continue
    const key = p.month + p.category
    if (paths.has(key) && paths.get(key) !== path) throw Error('Multiple monthly reports')
    paths.set(key, path)
  }
  return paths
}
async function read(tools, path) {
  if (!path) throw Error('Month not in the county monthly permit directory')
  let r = await tools.http.get(origin + path)
  // The Document Center can redirect to the same public path after setting a cookie.
  for (let i = 0; i < 3 && r.status === 302; i++) {
    if (![path, origin + path].includes(r.headers.location)) throw Error('Unexpected report redirect')
    r = await tools.http.get(origin + path)
  }
  if (r.status !== 200) throw Error('Permit PDF HTTP ' + r.status)
  return { r, records: report(r.body, path) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || date(from) > date(to))
    throw Error('Only a valid date range is accepted')
  const paths = await reports(tools),
    rows = [],
    ids = new Set()
  for (let month = from.slice(0, 7); month <= to.slice(0, 7); ) {
    for (const category of kinds) {
      const { records } = await read(tools, paths.get(month + category))
      for (const { request_identifier, date } of records) {
        if (date < from || date > to) continue
        if (ids.has(request_identifier)) throw Error('Duplicate permit in monthly reports')
        ids.add(request_identifier)
        rows.push({ request_identifier, date, category })
      }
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
      .join() !== 'category,date,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^B-\d\d-\d+$/.test(input.request_identifier) ||
    !kinds.includes(input.category)
  )
    throw Error('Expected one unchanged permit row')
  const month = date(input.date).slice(0, 7)
  const paths = await reports(tools)
  const { r, records } = await read(tools, paths.get(month + input.category))
  const item = records.find((x) => x.request_identifier === input.request_identifier)
  if (!item || item.date !== input.date || item.category !== input.category)
    throw Error('Permit row does not match report')
  await tools.capture.save('report', r)
}
