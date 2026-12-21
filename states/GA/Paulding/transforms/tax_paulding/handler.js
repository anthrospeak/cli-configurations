// The Paulding Board of Assessors' 2026 digest links these two annual tables.
const reports = [
  {
    year: 2025,
    pages: 193,
    url: 'https://www.paulding.gov/DocumentCenter/View/18832/2025-Paulding-Sales',
  },
  {
    year: 2024,
    pages: 194,
    url: 'https://www.paulding.gov/DocumentCenter/View/14732/2024-Paulding-Sales',
  },
]
// Bounded Flate decoder for page streams in the offline CLI.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32) throw Error('Unexpected PDF compression')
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
        for (let i = 0; i < n; i++) reversed = (reversed << 1) | ((code >> i) & 1)
        for (let i = reversed; i < table.length; i += 1 << n) table[i] = (symbol << 5) | n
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
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
      distance = decoder(Array(32).fill(5))
    } else if (kind === 2) {
      const nl = read(5) + 257,
        nd = read(5) + 1,
        nc = read(4) + 4
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
      const widths = Array(19).fill(0)
      for (let i = 0; i < nc; i++) widths[order[i]] = read(3)
      const next = decoder(widths),
        lengths = []
      while (lengths.length < nl + nd) {
        const symbol = next()
        if (symbol < 16) lengths.push(symbol)
        else {
          const n = symbol === 16 ? 3 + read(2) : symbol === 17 ? 3 + read(3) : 11 + read(7)
          for (let i = 0; i < n; i++) lengths.push(symbol === 16 ? lengths.at(-1) : 0)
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
      const size = l < 8 ? l + 3 : l === 28 ? 258 : 3 + ((4 + (l & 3)) << shift) + read(shift)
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
  let a = 1,
    b = 0
  for (let i = 0; i < length; i++) {
    a = (a + output[i]) % 65521
    b = (b + a) % 65521
  }
  const n = bytes.length
  if (
    (a | (b << 16)) !==
    ((bytes[n - 4] << 24) | (bytes[n - 3] << 16) | (bytes[n - 2] << 8) | bytes[n - 1])
  )
    throw Error('Invalid PDF stream checksum')
  return output.subarray(0, length)
}
// Fixed-layout, text-native reports. Follow the PDF page tree in order,
// including the second content stream on split pages. Decode both Identity-H
// fonts via the report's ToUnicode dictionaries, never approximate glyph IDs.
function scan(bytes, report, id) {
  const { year, pages } = report
  const tail = bytes.subarray(-128).toString()
  const start = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail)?.[1])
  if (!Number.isSafeInteger(start) || start < 1 || start >= bytes.length)
    throw Error('Missing PDF cross reference')
  const offsets = bytes.subarray(start).toString().split(/\r?\n/)
  function object(n, size = 256) {
    const pos = 1 + Number(offsets[Number(n) + 2]?.slice(0, 10))
    const obj = bytes.subarray(pos, pos + size).toString()
    if (!obj.startsWith(n + ' 0 obj\n')) throw Error('Incorrect digest object')
    return { pos, obj }
  }
  const root = object(2, 4000).obj
  const refs = [.../\/Kids \[([^\]]+)\]/.exec(root)[1].matchAll(/(\d+) 0 R/g)]
  if (refs.length !== pages || !root.includes('/Count ' + pages + '\n'))
    throw Error('Incomplete Paulding report')
  function font(n) {
    const codes = /beginbfchar (.*?) endbfchar/.exec(object(n, 1800).obj)[1]
    return Object.fromEntries(
      [...codes.matchAll(/<([\dA-F]{4})> <([\dA-F]{4})>/g)].map(([, glyph, u]) => [
        glyph,
        String.fromCharCode(parseInt(u, 16)),
      ]),
    )
  }
  const maps = { 1: font(10), 2: font(18) }
  function stream(n) {
    const { pos, obj } = object(n)
    const head = /^\d+ 0 obj\n<<\n\/Filter \/FlateDecode\n\/Length (\d+)\n>>\nstream\n/.exec(obj)
    if (!head) throw Error('Unexpected page encoding')
    const offset = pos + head[0].length
    return Buffer.from(inflate(bytes.subarray(offset, offset + Number(head[1])))).toString()
  }
  const expected = [
    'Paulding County',
    year + ' Sales',
    'ACCOUNT',
    'NEIGHBORHOOD',
    'STREET NUMBER',
    'STREET NAME',
    'DB-DP',
    'SALE CODE',
    'SALEDATE',
    'SALE PRICE',
    year + 1 + ' VALUE',
    'YEAR',
    'BLDG_TYPE',
    'HEATED AREA',
    'ACRES',
  ]
  const matches = []
  for (const [index, ref] of refs.entries()) {
    const objects = /\/Contents \[ ([\d R]+)\]/.exec(object(ref[1]).obj)[1]
    const text = [...objects.matchAll(/(\d+) 0 R/g)].map((m) => stream(m[1])).join('')
    const cells = [
      ...text.matchAll(
        /\/F([12]) [\d.]+ Tf\n1 0 0\.000000 -1 ([\d.]+) ([\d.]+) Tm\n\[([^\]]*)\] TJ/g,
      ),
    ]
    const count = (cells.length - 16) / 13
    if (!Number.isInteger(count) || count < 1 || cells.length !== text.split(' Tm\n').length - 1)
      throw Error('Unexpected report columns')
    function decode(c) {
      const map = maps[c[1]]
      let result = ''
      for (const [, hex] of c[4].matchAll(/<([A-F\d]+)>/g)) {
        for (let j = 0; j < hex.length; j += 4) {
          const value = map[hex.slice(j, j + 4)]
          if (!value) throw Error('Unmapped report glyph')
          result += value
        }
      }
      return result.trim().replace(/\s+/g, ' ')
    }
    if (
      expected.some((s, j) => decode(cells[j]) !== s) ||
      decode(cells.at(-1)) !== index + 1 + ' of ' + pages
    )
      throw Error('Wrong Paulding report heading or pagination')
    for (let i = 15; i < cells.length - 1; i += 13) {
      const account = decode(cells[i])
      if (!/^\d+$/.test(account)) throw Error('Unrecognized account column')
      if (account !== id) continue
      const line = cells.slice(i, i + 13)
      if (
        line.some(
          (cell, j) =>
            cell[3] !== line[0][3] || (j > 0 && Number(cell[2]) <= Number(line[j - 1][2])),
        )
      )
        throw Error('Misaligned account row')
      const [parcel, , number, street, deed, code, date, price, value, built, building, heated] =
        line.map(decode)
      matches.push({
        parcel,
        number,
        street,
        deed,
        code,
        date,
        price,
        value,
        built,
        building,
        heated,
        year,
      })
    }
  }
  return matches
}
function situs(row) {
  const words = row.street.toUpperCase().split(' ')
  const dir = /^(N|E|S|W|NW|SW|NE|SE)$/
  let unit = null
  if (/^(?:UNIT|APT|STE|SUITE|#)$/.test(words.at(-2))) {
    unit = words.pop()
    words.pop()
    if (!/^(?=.*\d)[A-Z0-9-]+$/.test(unit) || /^0+$/.test(unit))
      throw invalidSourceRecord;
  }
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffix = words.pop()
  const pre = dir.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}$/.test(row.number) ||
    /^9{5,}$/.test(row.number) ||
    !name ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    words.some((w) => dir.test(w)) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|UNASSIGNED|UNNAMED|UNKNOWN|TBD|NA|UNDEFINED|PENDING|UNK|VACANT|NONE|NULL|UNAVAILABLE|NO ADDRESS|NOT ASSIGNED|NO NAME|PO BOX|P O BOX|TEST|MULTIPLE|VARIOUS|REDACTED)\b/.test(
      name,
    ) ||
    !/^(?:DR|CT|LN|WAY|TRL|TRCE|RD|CIR|ST|PL|PLZ|BLVD|AVE|HWY|PKWY|TER|PATH|PT|RUN|PASS|CV|LOOP|SQ|BND|VW|RDG|GRV|XING|WALK|PARK|HOLW|CRK|GLN|MNR|LNDG|SPGS|HLS|EXT|PK|HTS|MDW|HL|LK|ROW|VLY|CRES)$/.test(
      suffix,
    )
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'GA',
    county_name: 'Paulding',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    street_number: row.number,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
  }
}
function dollars(raw) {
  if (!/^\$(?:0|[1-9]\d{0,2}(?:,\d{3})*)$/.test(raw))
    throw Error('Missing or invalid digest amount')
  const value = Number(raw.slice(1).replace(/,/g, ''))
  if (!Number.isSafeInteger(value)) throw Error('Unsafe amount')
  return value
}
function saleDate(row) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(row.date)
  if (!m || Number(m[3]) !== row.year) throw invalidSourceRecord;
  const day = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (new Date(day).toISOString().slice(0, 10) !== day) throw invalidSourceRecord;
  return day
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const id = /^digest-202[45]-([1-9]\d{0,8})$/.exec(captures[0]?.name)?.[1]
  if (
    !id ||
    captures.length !== reports.length ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const cite = (type, key, year) =>
    link(type + '_has_source_http_request', key, 'source_http_request_' + year)
  const rows = []
  for (const report of reports) {
    const { year, url } = report
    const capture = captures.find((c) => c.name === 'digest-' + year + '-' + id)
    if (
      capture?.request.url !== url ||
      capture.request.method !== 'GET' ||
      Object.keys(capture.request.multiValueQueryString ?? {}).length
    )
      throw invalidSourceRecord;
    const matches = scan(readCaptureBytes(capture.name), report, id)
    const req = 'source_http_request_' + year
    await writeJson(req, capture.request)
    await link(
      'source_http_request_has_source_document',
      req,
      input.capture_documents[capture.name],
    )
    if (!matches.length) continue
    const file = 'file_' + year
    await writeJson(file, {
      name: 'Paulding County ' + year + ' Sales',
      original_url: url,
      file_format: 'pdf',
    })
    await cite('file', file, year)
    for (const row of matches) rows.push({ ...row, day: saleDate(row) })
  }
  if (!rows.length) throw invalidSourceRecord;
  rows.sort((a, b) => b.day.localeCompare(a.day))
  const first = rows[0],
    address = situs(first)
  if (rows.some((row) => JSON.stringify(situs(row)) !== JSON.stringify(address)))
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: first.parcel,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (/^(?:1[7-9]\d\d|20\d\d)$/.test(first.built) && Number(first.built) <= first.year + 1) {
    property.property_structure_built_year = Number(first.built)
    if (first.building && first.building !== 'Vacant' && /^[1-9][\d,]+$/.test(first.heated)) {
      property.build_status = 'Improved'
      property.area_under_air = first.heated.replace(/,/g, '')
    }
  }
  await writeJson('property', property)
  await writeJson('normalized_address', address)
  // Required location relationship. No survey location in these tables.
  await writeJson('location', {
    block: null,
    lot: null,
    range: null,
    section: null,
    township: null,
  })
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')
  for (const year of new Set(rows.map((r) => r.year))) {
    await link('property_has_file', 'property', 'file_' + year)
    for (const name of ['property', 'normalized_address', 'location']) await cite(name, name, year)
  }
  // The VALUE column is explicitly labelled with the subsequent tax year.
  // Multiple transfers in one report repeat the same market value.
  for (const year of new Set(rows.map((r) => r.year))) {
    const values = new Set(rows.filter((row) => row.year === year).map((row) => dollars(row.value)))
    if (values.size !== 1) throw Error('Conflicting market values for one tax year')
    const tax_year = year + 1,
      key = 'tax_' + tax_year
    await writeJson(key, {
      tax_year,
      property_market_value_amount: [...values][0],
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
    await cite('tax', key, year)
    await link('tax_has_file', key, 'file_' + year)
    await link('property_has_tax', 'property', key)
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
