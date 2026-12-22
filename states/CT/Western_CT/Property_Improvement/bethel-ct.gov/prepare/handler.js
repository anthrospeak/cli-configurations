function day(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: 0:00| 12:00:00 AM)?$/.exec(value)
  if (!m) throw Error('Unsupported transfer date')
  const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (
    date <= '1900-01-01' ||
    date === '1970-01-01' ||
    date > '2099-12-31' ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error('Bad transfer date')
  return date
}
// Bounded zlib decoder for M5 forms with one dynamic Huffman block.
function inflate(bytes) {
  const fail = () => {
    throw Error('Unsupported or corrupt M5 form')
  }
  if (bytes[0] !== 120 || bytes[1] !== 156) fail()
  let bit = 16
  function get(n) {
    let value = 0
    if (bit + n > bytes.length * 8) fail()
    for (let i = 0; i < n; i++, bit++)
      value |= ((bytes[bit >> 3] >> (bit & 7)) & 1) << i
    return value
  }
  function tree(lengths) {
    const codes = []
    let next = 0
    for (let n = 1; n <= 15; n++) {
      next *= 2
      const row = (codes[n] = new Map())
      lengths.forEach((len, i) => {
        if (len === n) row.set(next++, i)
      })
      if (next > 2 ** n) fail()
    }
    return () => {
      let code = 0
      for (let n = 1; n <= 15; n++) {
        code = code * 2 + get(1)
        if (codes[n].has(code)) return codes[n].get(code)
      }
      fail()
    }
  }
  if (get(1) !== 1 || get(2) !== 2) fail()
  const nl = 257 + get(5),
    nd = 1 + get(5),
    nc = 4 + get(4),
    sizes = []
  const order = [
    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
  ]
  for (let i = 0; i < nc; i++) sizes[order[i]] = get(3)
  const code = tree(sizes),
    lengths = []
  while (lengths.length < nl + nd) {
    const c = code()
    if (c < 16) lengths.push(c)
    else {
      if (c === 16 && !lengths.length) fail()
      const n = c === 16 ? 3 + get(2) : c === 17 ? 3 + get(3) : 11 + get(7)
      lengths.push(...Array(n).fill(c === 16 ? lengths.at(-1) : 0))
    }
  }
  if (lengths.length !== nl + nd || !lengths[256]) fail()
  const lit = tree(lengths.slice(0, nl)),
    dist = tree(lengths.slice(nl))
  const base = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67,
    83, 99, 115, 131, 163, 195, 227, 258,
  ]
  const out = []
  for (;;) {
    if (out.length > 131072) fail()
    const x = lit()
    if (x === 256) break
    if (x < 256) {
      out.push(x)
      continue
    }
    if (x > 285) fail()
    const i = x - 257,
      len = base[i] + get(i === 28 ? 0 : Math.max(0, (i >> 2) - 1))
    const d = dist(),
      e = (d >> 1) - 1
    const offset = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << e) + get(e)
    if (d >= 30 || offset > out.length) fail()
    for (let j = 0; j < len; j++) out.push(out[out.length - offset])
  }
  let a = 1,
    b = 0
  for (const c of out) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  const end = Math.ceil(bit / 8)
  if (
    bytes[end] !== b >> 8 ||
    bytes[end + 1] !== (b & 255) ||
    bytes[end + 2] !== a >> 8 ||
    bytes[end + 3] !== (a & 255)
  )
    fail()
  if (end + 4 !== bytes.length) fail()
  return out.map((c) => String.fromCharCode(c)).join('')
}
// Bethel Building Department M5 monthly issued-permit reports. These
// contain digitally printed cells in compressed PDF form XObjects.
const host = 'https://bethel-ct.gov'
const prefix =
  host + '/vertical/sites/%7B90B1B948-C443-4CA6-8B88-90B1EEA9B1E2%7D/uploads/'
const months =
  'January February March April May June July August September October November December'.split(
    ' ',
  )
function iso(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Expected ISO date')
  return s
}
function reportMonth(url) {
  const m =
    /^([A-Za-z]+)_(20\d\d)_(?:Monthly_)?Permits?(?:_Issued|_Report)(?:\(\d+\))?\.pdf$/i.exec(
      url.slice(prefix.length),
    )
  if (!url.startsWith(prefix) || !m || !months.includes(m[1]))
    throw Error('Unrecognized report link')
  return m[2] + '-' + String(months.indexOf(m[1]) + 1).padStart(2, '0')
}
function records(bytes, url) {
  const month = reportMonth(url)
  if (bytes.length > 3000000) throw Error('Report too large')
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  if (!pdf.startsWith('%PDF-1.') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Missing PDF')
  const pages = Number(pdf.match(/\/Count\s+(\d+)\s*\/Kids/)?.[1])
  const rows = [],
    seen = new Set()
  let titles = 0,
    bodies = 0,
    header,
    printed
  // PDFium repeats the first page form as the clipped header on later
  // pages. Read each distinct body once, including continuations.
  const forms =
    /(\d+) 0 obj\s*<<\s*\/BBox\s*\[\s*0 0 684 [\d.]+\]\s*\/Filter\s*\/FlateDecode\s*\/Length (\d+)[\s\S]{0,550}?>>\s*stream\r?\n/g
  for (const m of pdf.matchAll(forms)) {
    const start = m.index + m[0].length,
      end = start + Number(m[2])
    if (!/^\r?\nendstream/.test(pdf.slice(end, end + 15)))
      throw Error('Bad form size')
    const stream = inflate(bytes.subarray(start, end))
    const cells = []
    for (const t of stream.matchAll(
      /1 0 0 -1 ([\d.]+) ([\d.]+) Tm\r?\n\[(.*?)\] TJ/g,
    )) {
      const value = Array.from(
        t[3].matchAll(/\(((?:\\.|[^()])*)\)/g),
        (s) => s[1],
      )
        .join('')
        .replace(/\\([()\\])/g, '$1')
        .replace(/\\240/g, ' ')
        .trim()
      cells.push({ x: +t[1], y: +t[2], value })
    }
    if (cells.length !== stream.split(' TJ').length - 1 || !cells.length)
      throw Error('Unsupported M5 text encoding')
    if (cells[0].value === 'M5 Permit Report') {
      const range = /^From (\S+) To (\S+)$/.exec(cells[1].value)
      const last = new Date(month + '-01')
      last.setUTCMonth(last.getUTCMonth() + 1, 0)
      if (
        !range ||
        day(range[1]) !== month + '-01' ||
        day(range[2]) < last.toISOString().slice(0, 10)
      )
        throw Error('Wrong report period')
      titles++
      continue
    }
    if (seen.has(stream)) continue
    seen.add(stream)
    bodies++
    if (/^Count by /.test(cells[0].value) && printed) continue
    if (!header) {
      header = cells.splice(0, 38)
      if (
        header.map((c) => c.value).join(' ') !==
        'Application Date Permit Date Permit Number Permit Close Date Permit Type Parcel Owner Legal Address Work PrintKey Work SWIS / Unique id Property Class Company Contractor Contractor Addr. Contractor Phone Work Description Square Footage Cost of Construction Fee Total Parcel Zone Flood Zone Flags'
      )
        throw Error('Changed M5 table headings')
    }
    for (const c of cells) {
      if (c.x === 6) {
        if (printed) throw Error('Unexpected record after totals')
        rows.push([])
      }
      if (!rows.length) throw Error('Orphaned permit data')
      rows.at(-1).push(c)
      if (c.x === 6 && c.value === 'Total:') printed = true
    }
  }
  const total = rows.pop()
  if (
    !pages ||
    titles !== pages ||
    bodies !== pages ||
    !printed ||
    total[1]?.value !== String(rows.length)
  )
    throw Error('Incomplete M5 report')
  const shift = header[14].x - 461
  if (
    Math.abs(shift) > 25 ||
    Math.abs(header[11].x - shift - 411) > 1 ||
    Math.abs(header[32].x - shift - 1092) > 2
  )
    throw Error('Unsupported M5 column positions')
  const all = rows
    .map((cells) => {
      const get = (x, delta = 0) =>
        cells
          .filter((c) => Math.abs(c.x - x - delta) < 1.5)
          .map((c) => c.value)
          .join(' ')
          .trim()
      const request_identifier = get(116.56),
        issued = day(get(66.79))
      if (
        !/^(?:B|M|PZ)-\d\d-\d{4}$/.test(request_identifier) ||
        cells[1].y !== cells[2].y
      )
        throw Error('Invalid permit row')
      return {
        request_identifier,
        issued,
        applied: get(6),
        closed: get(173.35),
        kind: get(223.16),
        street: get(391.69, shift),
        parcel: get(460.98, shift),
        company: get(593.64, shift),
        work: get(885.74, shift),
        fee: get(1091.01, shift),
      }
    })
    .filter(
      (r) =>
        !r.request_identifier.startsWith('PZ-') && r.issued.startsWith(month),
    )
  if (new Set(all.map((r) => r.request_identifier)).size !== all.length)
    throw Error('Ambiguous building permit')
  return all
}
async function report(tools, month) {
  const index = await tools.http.request({
    method: 'GET',
    url: host + '/index.asp',
    multiValueQueryString: { SEC: ['780497CC-1470-4443-88A1-525207E6D44D'] },
  })
  if (index.status !== 200) throw Error('Permit directory HTTP ' + index.status)
  const $ = tools.cheerio.load(index.text())
  const label =
    months[+month.slice(5) - 1] + ' ' + month.slice(0, 4) + ' Permits Issued'
  const links = $('a')
    .toArray()
    .filter((a) => $(a).text().trim() === label)
  if (links.length !== 1)
    throw Error('Missing or ambiguous Bethel monthly report')
  const url = host + $(links[0]).attr('href').trim()
  if (reportMonth(url) !== month) throw Error('Wrong monthly link')
  await new Promise((resolve) => setTimeout(resolve, 1600))
  const reply = await tools.http.get(url)
  if (reply.status !== 200) throw Error('M5 report HTTP ' + reply.status)
  return { rows: records(reply.body, url), reply }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || iso(from) > iso(to))
    throw Error('Dates only')
  const result = []
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); ) {
    if (m !== from.slice(0, 7))
      await new Promise((resolve) => setTimeout(resolve, 1800))
    const { rows } = await report(tools, m)
    for (const { issued, request_identifier } of rows)
      if (issued >= from && issued <= to)
        result.push({ request_identifier, issued })
    const next = new Date(m + '-01')
    next.setUTCMonth(next.getUTCMonth() + 1)
    m = next.toISOString().slice(0, 7)
  }
  return result
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(params || {}).length ||
    Object.keys(input).sort().join() !== 'issued,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^[BM]-\d\d-\d{4}$/.test(input.request_identifier)
  )
    throw Error('Unchanged Bethel permit list row required')
  const { rows, reply } = await report(tools, iso(input.issued).slice(0, 7))
  if (
    !rows.some(
      (r) =>
        r.request_identifier === input.request_identifier &&
        r.issued === input.issued,
    )
  )
    throw Error('Missing or conflicting permit')
  await tools.capture.save('issued', reply)
}
