// Bounded DEFLATE decoder for the PDF page streams in the standalone CLI runtime.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32)
    throw Error('Unexpected PDF compression')
  let cursor = 2,
    bits = 0,
    count = 0
  const output = new Uint8Array(64 * 1024)
  let length = 0
  function read(width) {
    while (count < width) {
      if (cursor >= bytes.length) throw Error('Short PDF stream')
      bits |= bytes[cursor++] << count
      count += 8
    }
    const value = bits & ((1 << width) - 1)
    bits >>>= width
    count -= width
    return value
  }
  // Canonical Huffman codes, in DEFLATE transmission order.
  function decoder(widths) {
    const max = Math.max(...widths)
    const table = new Uint32Array(1 << max)
    let code = 0
    for (let n = 1; n <= max; n++) {
      code <<= 1
      for (let symbol = 0; symbol < widths.length; symbol++) {
        if (widths[symbol] !== n) continue
        let reversed = 0
        for (let i = 0; i < n; i++)
          reversed = (reversed << 1) | ((code >> i) & 1)
        for (let i = reversed; i < table.length; i += 1 << n)
          table[i] = (symbol << 5) | n
        code++
      }
    }
    return () => {
      while (count < max) {
        if (cursor >= bytes.length) throw Error('Truncated code')
        bits |= bytes[cursor++] << count
        count += 8
      }
      const entry = table[bits & (table.length - 1)]
      if (!entry) throw Error('Bad Huffman code')
      bits >>>= entry & 31
      count -= entry & 31
      return entry >>> 5
    }
  }
  let final
  do {
    final = read(1)
    const kind = read(2)
    if (kind === 0) {
      read(count % 8)
      const size = read(16)
      if ((size ^ read(16)) !== 65535 || length + size > output.length)
        throw Error('Bad stored block')
      for (let i = 0; i < size; i++) output[length++] = read(8)
      continue
    }
    let literal, distance
    if (kind === 1) {
      literal = decoder(
        Array.from({ length: 288 }, (_, i) =>
          i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8,
        ),
      )
      distance = decoder(Array(32).fill(5))
    } else if (kind === 2) {
      const nl = read(5) + 257,
        nd = read(5) + 1,
        nc = read(4) + 4
      const order = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
      ]
      const widths = Array(19).fill(0)
      for (let i = 0; i < nc; i++) widths[order[i]] = read(3)
      const next = decoder(widths),
        lengths = []
      while (lengths.length < nl + nd) {
        const symbol = next()
        if (symbol < 16) lengths.push(symbol)
        else {
          const n =
            symbol === 16
              ? 3 + read(2)
              : symbol === 17
                ? 3 + read(3)
                : 11 + read(7)
          for (let i = 0; i < n; i++)
            lengths.push(symbol === 16 ? lengths.at(-1) : 0)
        }
      }
      literal = decoder(lengths.slice(0, nl))
      distance = decoder(lengths.slice(nl))
    } else throw Error('Bad block type')
    while (true) {
      const key = literal()
      if (key === 256) break
      if (length >= output.length) throw Error('PDF stream too large')
      if (key < 256) {
        output[length++] = key
        continue
      }
      const l = key - 257
      const shift = (l >> 2) - 1
      const size =
        l < 8
          ? l + 3
          : l === 28
            ? 258
            : 3 + ((4 + (l & 3)) << shift) + read(shift)
      const d = distance()
      const extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + read(extra)
      if (back > length || length + size > output.length || d >= 30 || l > 28)
        throw Error('Invalid PDF back-reference')
      for (let j = 0; j < size; j++) {
        output[length] = output[length - back]
        length++
      }
    }
  } while (!final)
  return output.subarray(0, length)
}

// Inspectional Services monthly report, Town of Plymouth, Massachusetts.
const url = 'https://plymouth-ma.gov/Archive/ViewFile/Item/550'
function calendar(s) {
  if (typeof s !== 'string' || !/^2026-03-(?:0[1-9]|[12]\d|3[01])$/.test(s))
    throw Error('Expected a date within March 2026')
  return s
}
function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192)
    s += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return s
}
function parse(bytes) {
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-1.4') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Expected intact permit report')
  const streams = new Map()
  for (const m of pdf.matchAll(
    /\n(\d+) 0 obj\n<<\/Filter \/FlateDecode\n\/Length (\d+)>> stream\n/g,
  )) {
    const start = m.index + m[0].length,
      end = start + Number(m[2])
    if (!pdf.startsWith('\nendstream', end) || streams.has(m[1]))
      throw Error('Bad PDF stream')
    streams.set(m[1], bytes.subarray(start, end))
  }
  const stream = (id) => binary(inflate(streams.get(id)))
  // Read the report font maps. The PDF uses absolute, continuous y coordinates across pages.
  function font(id) {
    const object = pdf.split('\n' + id + ' 0 obj\n')[1]?.split('endobj')[0]
    const ref = object?.match(/\/ToUnicode (\d+) 0 R/)?.[1]
    if (!ref) throw Error('Missing text encoding')
    const map = new Map()
    for (const line of stream(ref).split('\n')) {
      const codes = [...line.matchAll(/<([\dA-F]{4})>/g)].map((m) =>
        parseInt(m[1], 16),
      )
      if (codes.length < 2 || line.endsWith('<FFFF>')) continue
      const first = codes[0],
        last = codes.length === 3 ? codes[1] : first
      for (let i = first; i <= last; i++)
        map.set(i, String.fromCharCode(codes.at(-1) + i - first))
    }
    return map
  }
  const fonts = { 4: font(4), 12: font(12) }
  const pages = [...pdf.matchAll(/\/Contents (\d+) 0 R/g)]
  if (
    pages.length !== pdf.match(/\/Type \/Page\n/g)?.length ||
    pages.length < 2
  )
    throw Error('Missing report pages')
  const values = [],
    totals = [],
    counts = []
  for (const [page, m] of pages.entries()) {
    const source = stream(m[1])
    const header = []
    for (const b of source.matchAll(
      /BT\n\/F(4|12) [\d.]+ Tf\n1 0 0 -1 ([\d.]+) ([\d.]+) Tm\n([\s\S]*?)\nET/g,
    )) {
      const x = Number(b[2]),
        y = Number(b[3])
      let text = ''
      for (const segment of b[4].matchAll(/<([0-9A-F]+)> Tj/g)) {
        if (segment[1].length % 4) throw Error('Incomplete report text')
        for (const hex of segment[1].match(/..../g)) {
          const ch = fonts[b[1]].get(parseInt(hex, 16))
          if (!ch) throw Error('Unmapped permit glyph')
          text += ch
        }
      }
      if (b[1] === '12') {
        if (text.startsWith('$')) totals.push(text)
        else header.push(text)
      } else if (!page) counts.push(text)
      else values.push({ x, y, text })
    }
    if (
      page &&
      header.join(' ') !==
        'Record Type Record Location Mbl Permit License Issued Date Description of Work Document Title Estimated Cost Applicant Name Applicant PhoneNo Owner Name Total Paid'
    )
      throw Error('Unexpected permit columns')
  }
  if (
    counts.shift() !== 'Permits Issued March 2026' ||
    counts.shift() !== 'Count' ||
    counts.length !== 10 ||
    totals.length !== 2
  )
    throw Error('Unexpected report period or totals')
  const rows = [],
    types = new Map()
  // Each row starts at the same baseline as the issued date, with additional wrapped lines below.
  for (const { x, y, text } of values.sort((a, b) => a.y - b.y || a.x - b.x)) {
    if (x < 160 && !text.startsWith('Addition/')) {
      rows.push({ start: y, fields: Array(12).fill('') })
    }
    const row = rows.at(-1)
    if (!row) throw Error('Missing record type')
    const col = [
      160, 215, 303, 350, 410, 550, 615, 690, 780, 850, 940, 1010,
    ].findIndex((limit) => x < limit)
    if (col < 0 || (col === 4 && row.start !== y))
      throw Error('Unaligned record')
    row.fields[col] = (
      row.fields[col] +
      ([1, 3].includes(col) ? '' : ' ') +
      text
    ).trim()
  }
  const result = new Map()
  let paid = 0
  for (const { fields } of rows) {
    const [type, id, site, parcel, date, work, title, , , , , amount] = fields
    types.set(type, (types.get(type) || 0) + 1)
    if (
      !/^[A-Z]+-\d\d-\d+$/.test(id) ||
      !/^03\/\d\d\/2026$/.test(date) ||
      !/^\$[\d,]+\.\d\d$/.test(amount)
    )
      throw Error('Malformed record')
    const issued = calendar('2026-03-' + date.slice(3, 5))
    const cents = Number(amount.replace(/[$,.]/g, ''))
    paid += cents
    if (
      ['Zoning Permit', 'Denial Letter', 'Certificate of Completion'].includes(
        title,
      )
    )
      continue
    if (
      ![
        'Building Permit',
        'Sign Building Permit',
        'Electrical Permit',
        'Plumbing Permit',
        'Gas Permit',
        'Sheet Metal Permit',
        'Solar Permit',
      ].includes(title) ||
      result.has(id)
    )
      throw Error('Unknown document or conflicting permit')
    result.set(id, {
      type,
      id,
      site,
      parcel,
      issued,
      work,
      title,
      fee: cents / 100,
    })
  }
  if (
    [...types.values()].join(',') !== counts.join(',') ||
    paid !== Number(totals[1].replace(/[$,.]/g, ''))
  )
    throw Error('Incomplete report counts or payments')
  return result
}
async function load(tools) {
  const reply = await tools.http.get(url)
  if (reply.status !== 200 || reply.type !== 'application/pdf')
    throw Error('Plymouth report HTTP ' + reply.status)
  return { reply, records: parse(reply.body) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || calendar(from) > calendar(to))
    throw Error('Only ordered dates are accepted')
  const { records } = await load(tools)
  const rows = []
  for (const [request_identifier, { issued }] of records)
    if (issued >= from && issued <= to)
      rows.push({ request_identifier, issued })
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join(',') !== 'issued,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^[A-Z]+-\d\d-\d+$/.test(input.request_identifier)
  )
    throw Error('Expected unchanged permit row')
  calendar(input.issued)
  const { reply, records } = await load(tools)
  if (records.get(input.request_identifier)?.issued !== input.issued)
    throw Error('Missing or conflicting permit')
  await tools.capture.save('archive', reply)
}
