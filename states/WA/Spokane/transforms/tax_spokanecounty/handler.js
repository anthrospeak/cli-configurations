// Spokane County Treasurer, noncommercial use. No commercial use of lists of individuals.
// https://gisdatacatalog-spokanecounty.opendata.arcgis.com/pages/treasurer-data-disclaimer
// Layout: https://spokanecounty.maps.arcgis.com/sharing/rest/content/items/79de680443ee482cab3b9ac311771844/data
const url =
  'https://spokanecounty.maps.arcgis.com/sharing/rest/content/items/bd239ac5aa934a6fb491caec66d6a489/data'
const parcelPattern = /^(?!00000\.0000$)\d{5}\.\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  return id
}

// Pin this year's single pipe-delimited statement export. Reject layout changes.
function archive(b) {
  const u16 = (i) => b[i] | (b[i + 1] << 8)
  const u32 = (i) => (u16(i) | (u16(i + 2) << 16)) >>> 0
  const end = b.length - 22,
    cd = u32(end + 16),
    start = 30 + u16(26) + u16(28)
  if (
    b.length !== 29420780 ||
    u32(end) !== 0x06054b50 ||
    u16(end + 10) !== 1 ||
    u32(cd) !== 0x02014b50 ||
    u32(0) !== 0x04034b50 ||
    u16(6) !== 8 ||
    u16(8) !== 8 ||
    u32(cd + 42) !== 0 ||
    String.fromCharCode(...b.subarray(30, 30 + u16(26))) !==
      '2026ts_Dec04.txt' ||
    u32(cd + 16) !== 3349003135 ||
    u32(cd + 20) !== 29420578 ||
    u32(cd + 24) !== 402239226 ||
    start + 29420578 + 16 !== cd ||
    u32(cd - 12) !== 3349003135
  )
    throw Error('Incomplete or changed 2026 Spokane statement archive')
  // Verify all compressed bytes before interpreting the fixed export.
  const crcTable = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let n = i
    for (let j = 0; j < 8; j++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
    crcTable[i] = n
  }
  let crc = -1
  for (let i = 0; i < b.length; i++)
    crc = (crc >>> 8) ^ crcTable[(crc ^ b[i]) & 255]
  if (~crc >>> 0 !== 3559477927)
    throw Error('Spokane tax archive checksum mismatch')
  return b.subarray(start, cd)
}
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function site(street, city, zip, sub) {
  if ([street, city, zip, sub].some((v) => v != null && typeof v !== 'string'))
    throw invalidSourceRecord;
  const line = clean(street).toUpperCase(),
    town = clean(city).toUpperCase(),
    postal = clean(zip)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|PASS|PT|SQ|ALY|VW|CV|WALK|RDG|HL)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE |SPC )([A-Z0-9-]+))?$/.exec(
      line,
    )
  const other = clean(sub)
    .toUpperCase()
    .replace(/^(?:# ?|UNIT |APT |STE |SUITE |SPC )/, '')
  const unit = m?.[6] || other
  if (
    !m ||
    /^9{4,}$/.test(m[1]) ||
    /\b(?:BLDG|LOT|UNDETERMINED|ADDRESS UNKNOWN|NOT ASSIGNED|NO STREET|UNADDRESSED|UNDEFINED)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|APT|UNIT|SUITE|STE|SPC|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|N A|UNK|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNNAMED|UNNUMBERED|NO NAME|MULTIPLE|VACANT|WITHHELD|REDACTED|INVALID|XXX+|PENDING)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    (other && other !== unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (town && !/^[A-Z][A-Z '.-]*$/.test(town)) ||
    (postal && !/^99\d{3}(?:-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Spokane',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
    route_number: null,
  }
}
function inflate(bytes) {
  let cursor = 0,
    bits = 0,
    count = 0
  const output = new Uint8Array(402239226)
  let length = 0
  function read(width) {
    while (count < width) {
      if (cursor >= bytes.length) throw Error('Short statement stream')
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
      if (length >= output.length) throw Error('statement stream too large')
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
        throw Error('Invalid statement back-reference')
      if (size >= 12 && back >= size) {
        output.copyWithin(length, length - back, length - back + size)
        length += size
      } else
        for (let j = 0; j < size; j++) {
          output[length] = output[length - back]
          length++
        }
    }
  } while (!final)
  if (length !== output.length || cursor - Math.floor(count / 8) !== 29420578)
    throw Error('Truncated statements')
  return output
}

export const config = { timeoutMs: 300000 }
// Tax statements contain many charges per parcel. Only field 12 is the situs.
// Ignore billing and taxpayer addresses and all amounts due (balances, not bills).
function select(bytes, id) {
  const matches = []
  let start = 0,
    lines = 0
  while (start < bytes.length) {
    const end = bytes.indexOf(10, start)
    if (end === -1) throw Error('Incomplete tax statement row')
    const pos = bytes.indexOf(124, bytes.indexOf(124, start) + 1) + 1
    if (pos < 1 || pos >= end) throw Error('Invalid tax statement')
    if (
      bytes[pos] === id.charCodeAt(0) &&
      bytes[pos + 1] === id.charCodeAt(1) &&
      bytes[pos + 10] === 124 &&
      String.fromCharCode(...bytes.subarray(pos, pos + 10)) === id
    ) {
      if (end - start > 4096) throw Error('Invalid statement width')
      const row = String.fromCharCode(...bytes.subarray(start, end))
        .replace(/\r$/, '')
        .split('|')
      if (
        row.length !== 47 ||
        row[2] !== id ||
        row[3] !== '2026' ||
        row[36] !== row[3] ||
        /[^ -~]/.test(row[10] + row[11])
      )
        throw invalidSourceRecord;
      matches.push(row)
    }
    start = end + 1
    lines++
  }
  if (lines !== 1061730) throw Error('Incomplete tax archive')
  return reconcile(matches, id)
}
function reconcile(rows, id) {
  const [a, ...more] = rows.filter((r) => r[4] === 'Property Tax Principal')
  if (
    !a ||
    more.length ||
    a[2] !== id ||
    a[3] !== '2026' ||
    a[25] ||
    !a[23] ||
    new Set(rows.map((r) => r[27])).size !== rows.length ||
    rows.some((r) =>
      [0, 1, 2, 3, 10, 11, 23, 24, 25, 36].some((i) => a[i] !== r[i]),
    )
  )
    throw invalidSourceRecord;
  const money = (v) => {
    if (!/^\d+(?:\.\d{1,2})?$/.test(v) || Number(v) > Number.MAX_SAFE_INTEGER)
      throw Error('Invalid valuation')
    return Number(v)
  }
  return {
    site: site(a[11]),
    legal: clean(a[10]) || null,
    tax: {
      tax_year: Number(a[3]),
      property_land_amount: money(a[23]),
      property_building_amount: a[24] ? money(a[24]) : null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    },
  }
}
async function mapPreparedRecord({
  input,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const [cap, ...more] = input.captures.captures
  const id = validId(
    /^statement-(\d{5}-\d{4})$/.exec(cap?.name)?.[1]?.replace('-', '.'),
  )
  if (
    more.length ||
    cap.request.method !== 'GET' ||
    cap.request.url !== url ||
    Object.keys(cap.request).length !== 2 ||
    input.captures.sourceUrl !== url
  )
    throw invalidSourceRecord;
  const record = select(inflate(archive(await readCaptureBytes(cap.name))), id)
  const src = 'source_http_request'
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, src)
  }
  await writeJson(src, cap.request)
  await link(
    'source_http_request_has_source_document',
    src,
    input.capture_documents[cap.name],
  )
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: record.legal,
  })
  await emit('normalized_address', record.site)
  const legal = record.legal || ''
  const survey = /^(0[1-9]|[12]\d|3[0-6])-(2\d)-(4\d)\b/.exec(legal)
  const blocks = [...legal.matchAll(/\b(?:BLOCK |BLK |B)(\d+[A-Z]?)\b/g)]
  const lots = [...legal.matchAll(/\b(?:LOT |LT |L)(\d+[A-Z]?)\b/g)]
  const location = {
    section: survey?.[1] || null,
    township: survey?.[2] || null,
    range: survey?.[3] || null,
    block: blocks.length === 1 ? blocks[0][1] : null,
    lot: lots.length === 1 ? lots[0][1] : null,
  }
  if (!location.section && !location.block && !location.lot)
    throw invalidSourceRecord;
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('tax', record.tax)
  await emit('file', {
    name: 'Spokane County Treasurer 2026 tax statements',
    original_url: url,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_tax', 'property', 'tax')
  await link('property_has_file', 'property', 'file')
  await link('tax_has_file', 'tax', 'file')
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
