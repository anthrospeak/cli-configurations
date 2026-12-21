// Bounded RFC 1950/1951 reader for the report's FlateDecode text streams.
// Both CLI sandboxes expose bytes but no PDF text or compression library.
function inflate(bytes) {
  let pos = 16
  const out = []
  function bits(n) {
    if (pos + n > bytes.length * 8 - 32) throw Error('Truncated compressed text')
    let v = 0
    for (let i = 0; i < n; i++, pos++) v |= ((bytes[pos >> 3] >> pos % 8) & 1) << i
    return v
  }
  function decoder(lengths) {
    const tables = Array.from({ length: 16 }, () => new Map())
    let code = 0
    for (let n = 1; n <= 15; n++) {
      code *= 2
      lengths.forEach((len, k) => {
        if (len === n) tables[n].set(code++, k)
      })
      if (code > 2 ** n) throw Error('Invalid Huffman tree')
    }
    return () => {
      let prefix = 0
      for (let n = 1; n <= 15; n++) {
        prefix = 2 * prefix + bits(1)
        if (tables[n].has(prefix)) return tables[n].get(prefix)
      }
      throw Error('Invalid compressed symbol')
    }
  }
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32 || (256 * bytes[0] + bytes[1]) % 31)
    throw Error('Unsupported compression')
  let last = false
  do {
    last = bits(1)
    const mode = bits(2)
    if (mode !== 1 && mode !== 2) throw Error('Unexpected report compression block')
    let literal, distance
    if (mode === 1) {
      literal = decoder(
        Array.from({ length: 288 }, (_, n) => (n < 144 ? 8 : n < 256 ? 9 : n < 280 ? 7 : 8)),
      )
      distance = decoder(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
      const tree = Array(19).fill(0)
      for (let i = 0; i < nc; i++) tree[order[i]] = bits(3)
      const next = decoder(tree),
        lengths = []
      while (lengths.length < nl + nd) {
        const n = next()
        if (n < 16) lengths.push(n)
        else {
          if (n === 16 && !lengths.length) throw Error('Invalid repeat')
          const run = n === 16 ? 3 + bits(2) : n === 17 ? 3 + bits(3) : 11 + bits(7)
          lengths.push(...Array(run).fill(n === 16 ? lengths.at(-1) : 0))
        }
      }
      if (lengths.length !== nl + nd || !lengths[256]) throw Error('Invalid compressed text tree')
      literal = decoder(lengths.slice(0, nl))
      distance = decoder(lengths.slice(nl))
    }
    while (true) {
      if (out.length > 200000) throw Error('Oversized report stream')
      const symbol = literal()
      if (symbol === 256) break
      if (symbol < 256) {
        out.push(symbol)
        continue
      }
      if (symbol > 285) throw Error('Invalid length')
      const i = symbol - 257
      const length =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
          163, 195, 227, 258,
        ][i] + bits(i === 28 ? 0 : Math.max(0, (i >> 2) - 1))
      const d = distance(),
        extra = Math.max(0, (d >> 1) - 1)
      const offset = d < 4 ? d + 1 : 1 + ((2 + (d % 2)) << extra) + bits(extra)
      if (d >= 30 || offset > out.length) throw Error('Invalid distance')
      for (let j = 0; j < length; j++) out.push(out[out.length - offset])
    }
  } while (!last)
  let a = 1,
    b = 0
  for (const v of out) {
    a = (a + v) % 65521
    b = (b + a) % 65521
  }
  if (
    Math.ceil(pos / 8) + 4 !== bytes.length ||
    bytes.slice(-4).reduce((n, v) => 256 * n + v, 0) !== 65536 * b + a
  )
    throw Error('Corrupt PDF stream')
  return out.map((v) => String.fromCharCode(v)).join('')
}
// Use only the last revision of each page's direct FlateDecode stream.
function streams(bytes) {
  if (bytes.length > 6000000) throw Error('Oversize PDF')
  let raw = ''
  for (let i = 0; i < bytes.length; i += 2048) raw += String.fromCharCode(...bytes.subarray(i, i + 2048))
  if (!raw.startsWith('%PDF-') || raw.includes('/Encrypt') || !raw.trimEnd().endsWith('%%EOF'))
    throw Error('Invalid PDF')
  const objects = new Map()
  for (const m of raw.matchAll(/(?:^|[\r\n])(\d+) 0 obj\s*<<([\s\S]*?)>>\s*(stream\r?\n|endobj)/g)) {
    objects.set(m[1], { dict: m[2], start: m.index + m[0].length })
  }
  const tree = [...objects.values()].filter((v) => /\/Type\s*\/Pages\b/.test(v.dict))
  if (tree.length !== 1) throw Error('Unsupported page tree')
  const kids = tree[0].dict.match(/\/Kids\s*\[([^\]]+)\]/)?.[1] || ''
  const ids = Array.from(kids.matchAll(/(\d+) 0 R/g), (m) => m[1])
  if (!ids.length || ids.length !== Number(tree[0].dict.match(/\/Count\s*(\d+)/)?.[1]))
    throw Error('Missing PDF pages')
  return ids.map((id) => {
    const page = objects.get(id)?.dict
    const num = page?.match(/\/Contents\s*\[?\s*(\d+) 0 R\s*\]?/)?.[1]
    const obj = objects.get(num),
      length = Number(obj?.dict.match(/\/Length\s*(\d+)/)?.[1])
    if (
      !length ||
      !obj.dict.match(/\/Filter\s*\/FlateDecode/) ||
      !/^\s*endstream/.test(raw.slice(obj.start + length, obj.start + length + 20))
    )
      throw Error('Unsupported page stream')
    return inflate(bytes.subarray(obj.start, obj.start + length))
  })
}
// Hamilton County Plan Commission monthly reports. The date range is
// published for the whole table. There is no day field on a permit.
const months = 'January February March April May June July August September October'.split(' ')
const docs = [30827, 31155, 31895, 32096, 32859, 32948, 33012, 33136, 33422, 33493]
const day = (m) => new Date(Date.UTC(2026, m, 0)).getUTCDate()
const two = (m) => String(m).padStart(2, '0')
const url = (m) =>
  'https://www.hamiltoncounty.in.gov/DocumentCenter/View/' +
  docs[m - 1] +
  '/' +
  months[m - 1] +
  '-Permits-2026'
function monthOf(id) {
  const m = typeof id === 'string' && /^HC[A-Z/]+-\d{5}-(0[1-9]|10)-2026$/.exec(id)
  if (!m) throw Error('Invalid county permit identifier')
  return +m[1]
}
function entries(bytes, m) {
  const pages = streams(bytes),
    rows = [],
    seen = new Set()
  for (const [i, raw] of pages.entries()) {
    const cells = []
    for (const match of raw.matchAll(/([\d.]+) ([\d.]+) Tm\s*<([0-9A-F]+)>Tj/g)) {
      const text = match[3].replace(/..../g, (h) => String.fromCharCode(parseInt(h, 16) + 29)).trim()
      cells.push({ x: Math.round(+match[1]), y: +match[2], text })
    }
    const name = months[m - 1]
    for (const title of [
      'Hamilton County Plan Commission',
      'Monthly Permit Report',
      'Permit #',
      'Project Address',
      'Builder Name',
      'Page ' + (i + 1) + ' of ' + pages.length,
      'Permits for ' + name + ' 01, 2026 to ' + name + ' ' + day(m) + ', 2026',
    ]) {
      if (!cells.some((v) => v.text === title)) throw Error('Unverified monthly permit report: ' + title)
    }
    const ids = cells.filter((v) => v.x === 188)
    if (!ids.length || ids.length !== cells.filter((v) => v.x === 25 && v.y > 50).length)
      throw Error('Incomplete permit table')
    for (const { text: id, y } of ids) {
      if (monthOf(id) !== m || seen.has(id)) throw Error('Duplicate or out-of-month permit')
      seen.add(id)
      function cell(x, dy = 0, tolerance = 0.2) {
        const found = cells.filter((v) => v.x === x && Math.abs(v.y - y + dy) <= tolerance)
        if (found.length > 1) throw Error('Ambiguous permit column')
        return found[0]?.text || ''
      }
      const item = {
        request_identifier: id,
        permit_type: cell(25),
        description: cell(28, 18, 3),
        project_address: cell(472),
        applicant: cell(288),
        builder: cell(601),
      }
      if (
        !item.permit_type ||
        !item.project_address ||
        !item.description ||
        Object.values(item).some((x) => /[^ -~]/.test(x))
      )
        throw Error('Missing or invalid permit cells')
      rows.push(item)
    }
  }
  return rows
}
async function report(tools, m) {
  const response = await tools.http.get(url(m))
  if (response.status !== 200 || response.type !== 'application/pdf' || response.url !== url(m))
    throw Error('Unavailable permit report ' + response.status)
  return { response, rows: entries(response.body, m) }
}
export async function list({ from, to, params, tools, ...rest }) {
  const start = Number(from?.slice(5, 7)),
    end = Number(to?.slice(5, 7))
  if (
    Object.keys(rest).length ||
    Object.keys(params || {}).length ||
    !(start >= 1 && start <= end && end <= months.length) ||
    from !== '2026-' + two(start) + '-01' ||
    to !== '2026-' + two(end) + '-' + day(end)
  )
    throw Error('Expected whole published calendar months only')
  const rows = []
  for (let m = start; m <= end; m++) rows.push(...(await report(tools, m)).rows)
  return rows
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(params || {}).length ||
    Object.keys(input).sort().join() !==
      'applicant,builder,description,permit_type,project_address,request_identifier'
  )
    throw Error('Expected an unchanged permit row')
  const { response, rows } = await report(tools, monthOf(input.request_identifier))
  if (!rows.some((v) => Object.keys(v).every((k) => input[k] === v[k])))
    throw Error('Permit row differs from publication')
  await tools.capture.save('report', response)
}
