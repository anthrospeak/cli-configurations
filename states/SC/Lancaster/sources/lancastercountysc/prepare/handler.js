function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32)
    throw Error('Unexpected PDF compression')
  let cursor = 2,
    bits = 0,
    count = 0
  const output = new Uint8Array(512 * 1024)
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

function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}

function iso(value) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(value)
  const day = m && [m[3], m[1], m[2]].join('-')
  if (!validDate(day)) throw Error('Invalid report date')
  return day
}
function cells(page) {
  const result = []
  let x, y
  for (const raw of page.split('\n')) {
    const line = raw.trim()
    if (line.endsWith(' Tm'))
      [x, y] = line.split(/\s+/).slice(-3, -1).map(Number)
    if (line.endsWith(' Td')) {
      const [dx, dy] = line.split(/\s+/).map(Number)
      x += dx
      y += dy
    }
    const t = /^\((.*)\) Tj$/.exec(line)
    if (t)
      result.push({
        x: Math.round(x),
        y: -y,
        text: t[1].replace(/\\([()\\])/g, '$1').trim(),
      })
  }
  return result
}
const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
}
function siteAddress(raw) {
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const street_suffix_type = suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    !street_suffix_type ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:NA|UNKNOWN|UNK|TBD|NOT ASSIGNED|NO SITUS|VARIOUS|AND|OR|STE|SUITE|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD)$/.test(unit?.[1])
  )
    throw Error('Missing, placeholder or ambiguous Lancaster property address')
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Lancaster',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
const host = 'https://www.lancastercountysc.gov'
const months =
  'January February March April May June July August September October November December'.split(
    ' ',
  )
function reportPath(path, month) {
  const [y, m] = month.split('-')
  return (
    typeof path === 'string' &&
    new RegExp(
      '^/DocumentCenter/View/[1-9][0-9]*/' +
        months[+m - 1] +
        '-' +
        y +
        '-Development-Activity-Report-(?:w|with)-Attachments$',
      'i',
    ).test(path)
  )
}
function extract(bytes, month) {
  if (bytes.length > 12000000) throw Error('Report too large')
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Invalid county PDF')
  const streams = new Map()
  const obj =
    /\b(\d+) 0 obj\s*<<\/Filter\[?\/FlateDecode\]?\/Length (\d+)>>stream\r?\n/g
  for (let m; (m = obj.exec(pdf)); ) {
    const start = obj.lastIndex
    obj.lastIndex += Number(m[2])
    if (streams.has(m[1])) throw Error('Duplicate stream')
    streams.set(m[1], bytes.subarray(start, obj.lastIndex))
  }
  const sections = [
    'Commercial Permits Issued',
    'Permits Issued New Home Construction',
  ]
  const totals = new Map(),
    counts = new Map(),
    records = new Map()
  // Only read landscape report pages. Both appendices must reconcile to their printed totals.
  for (const page of pdf.matchAll(
    /\/Contents (\d+) 0 R\/CropBox\[0\.0 0\.0 792\.0 612\.0\]/g,
  )) {
    const stream = streams.get(page[1])
    if (!stream) throw Error('Missing landscape page')
    const data = inflate(stream)
    let text = ''
    for (let i = 0; i < data.length; i += 4096)
      text += String.fromCharCode(...data.subarray(i, i + 4096))
    if (!text.includes('(Permit Address) Tj')) continue
    const items = cells(text)
    const section = sections.find((s) => items.some((c) => c.text === s))
    const range = items[0].text.match(
      /^(?:Issued )?Date From (\d\d)\/0?1\/(\d{4}) and (?:Issued )?Date To (\d\d)\/(\d\d)\/(\d{4})$/,
    )
    if (
      !section ||
      !range ||
      range[2] + '-' + range[1] !== month ||
      range[5] + '-' + range[3] !== month ||
      !validDate(month + '-' + range[4]) ||
      new Date(Date.parse(month + '-' + range[4]) + 86400000)
        .toISOString()
        .startsWith(month)
    )
      throw Error('Unexpected permit report period')
    let row
    for (const cell of items) {
      const { x, y, text: t } = cell
      if (y < 116 || !t) continue
      if (x === 24) {
        if (!/^\d{9}$/.test(t) || records.has(t) || totals.has(section))
          throw Error('Unexpected or duplicate permit')
        row = { number: t, section, top: y, site: [], company: [] }
        records.set(t, row)
        counts.set(section, (counts.get(section) || 0) + 1)
      } else if (t === 'Total Permits') {
        const total = items.filter((c) => c.x > 740 && Math.abs(c.y - y) < 1)
        if (total.length !== 1 || totals.has(section))
          throw Error('Unclear permit count')
        totals.set(section, Number(total[0].text))
        row = null
      } else if (row) {
        const first = Math.abs(y - row.top) < 3
        let key
        if (x === 26) key = 'issued'
        else if ((x === 80 || x === 81) && y - row.top < 24) row.site.push(t)
        else if (x === 208 && first) key = 'kind'
        else if (x === 470 && first) key = 'pin'
        else if (x === 669 && first) key = 'fee'
        else if (x === 532 && first) key = 'person'
        else if (x === 532) row.company.push(t)
        if (key) {
          if (key in row)
            throw Error('Conflicting ' + key + ' for ' + row.number)
          row[key] = t
        }
      }
    }
  }
  if (sections.some((k) => !totals.has(k) || counts.get(k) !== totals.get(k)))
    throw Error('Incomplete Lancaster permit appendices')
  for (const r of records.values()) {
    r.issued = iso(r.issued)
    if (!r.issued.startsWith(month)) throw Error('Permit outside report period')
  }
  return records
}
function selected(row, issued) {
  if (
    !row ||
    row.issued !== issued ||
    !/^\d{4}[A-Z]?-[A-Z0-9]{2}-\d{3}\.\d\d$/.test(row.pin) ||
    row.pin.startsWith('0000-') ||
    !/^\d+\.\d\d$/.test(row.fee)
  )
    throw Error('Unverified permit details')
  const parts = norm(row.site.join(' ')).split(', ')
  if (
    parts.length !== 2 ||
    !/^([A-Z]+ )*[A-Z]+$/.test(parts[1]) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|NA|NONE|UNAVAILABLE|NULL|UNK|VACANT)\b/.test(
      parts[1],
    ) ||
    /^\d+ \d+ /.test(parts[0])
  )
    throw Error('Ambiguous city, street or suite')
  const address = siteAddress(parts[0])
  address.city_name = parts[1]
  const residential = row.kind === 'Residential New Home Construction'
  if (
    residential !== row.section.startsWith('Permits Issued New') ||
    (!residential &&
      !/^Commercial (?:New Construction|Upfit|Wall|Addition)\b/.test(row.kind))
  )
    throw Error('Unexpected permit type')
  return { address, residential }
}
async function download(tools, path, month) {
  if (!reportPath(path, month)) throw Error('Invalid county report link')
  const response = await tools.http.get(host + path)
  if (response.status !== 200)
    throw Error('County permit report HTTP ' + response.status)
  return { response, records: extract(response.body, month) }
}
export async function list({ from, to, params, tools }) {
  if (
    !validDate(from) ||
    !validDate(to) ||
    from > to ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only issue dates')
  const index = await tools.http.get(
    host + '/242/Development-Services-Activity-Reports',
  )
  if (index.status !== 200)
    throw Error('County report index HTTP ' + index.status)
  const $ = tools.cheerio.load(index.text())
  const rows = [],
    gaps = []
  for (let month = from.slice(0, 7); month <= to.slice(0, 7); ) {
    const paths = new Set()
    $('a[href]').each((_, a) => {
      const path = $(a).attr('href')
      if (reportPath(path, month)) paths.add(path)
    })
    if (paths.size !== 1)
      throw Error('No unique report with attachments for ' + month)
    const path = [...paths][0]
    const { records } = await download(tools, path, month)
    for (const row of records.values()) {
      if (row.issued < from || row.issued > to) continue
      try {
        selected(row, row.issued)
      } catch (e) {
        gaps.push(row.number + ' ' + e.message)
        continue
      }
      rows.push({ request_identifier: row.number, issued: row.issued, path })
    }
    const next = new Date(month + '-01')
    next.setUTCMonth(next.getUTCMonth() + 1)
    month = next.toISOString().slice(0, 7)
  }
  return {
    rows,
    gaps,
    portal_total: rows.length + gaps.length,
    listed_count: rows.length,
  }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'issued,path,request_identifier' ||
    Object.keys(params || {}).length ||
    !validDate(input.issued) ||
    typeof input.request_identifier !== 'string' ||
    !/^\d{9}$/.test(input.request_identifier)
  )
    throw Error('Expected one unchanged issue row')
  const { response, records } = await download(
    tools,
    input.path,
    input.issued.slice(0, 7),
  )
  selected(records.get(input.request_identifier), input.issued)
  await tools.capture.save('issued-' + input.issued, response)
}
