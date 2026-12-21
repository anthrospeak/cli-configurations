const url =
  'https://www.hartfordct.gov/files/assets/public/v/1/assessor/documents/2024-street-book.pdf'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const bad =
  /\b(?:N\/A|NONE|NULL|UNASSIGNED|UNK|UNKNOWN|NA|VACANT|UNNAMED|VARIOUS|MULTIPLE|NOT AVAILABLE|NO ADDRESS|NO STREET|TBD|UNAVAILABLE|PENDING|UNDETERMINED|NOT ASSIGNED|NOT APPLICABLE|UNDEFINED|NO NAME|PO BOX|TEST)\b/
function address(line, place, postal, unit) {
  let street = clean(line),
    city = clean(place),
    zip = clean(postal),
    u = clean(unit)
  if (
    bad.test(street + ' ' + city + ' ' + u) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^06\d{3}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  const extra = street.match(
    / (?:APT\.? *#? *|UNIT *#? *|SUITE *#? *|STE *#? *|# *)([A-Z0-9-]+)$/,
  )
  if (extra) {
    if (u && u !== extra[1]) throw Error('Unit conflict')
    u = extra[1]
    street = street.slice(0, -extra[0].length)
  }
  if (
    u &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(u) ||
      /^0+$|^(?:APT|UNIT|SUITE|REAR|STE)$/.test(u))
  )
    throw invalidSourceRecord;
  const tokens = street.replace(/\./g, '').split(' '),
    number = tokens.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AV: 'Ave',
    AVE: 'Ave',
    AVENUE: 'Ave',
    DR: 'Dr',
    DRIVE: 'Dr',
    LN: 'Ln',
    LANE: 'Ln',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CT: 'Ct',
    COURT: 'Ct',
    PL: 'Pl',
    PLACE: 'Pl',
    TER: 'Ter',
    TERRACE: 'Ter',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    WAY: 'Way',
    PKWY: 'Pkwy',
    PARKWAY: 'Pkwy',
    HWY: 'Hwy',
    HIGHWAY: 'Hwy',
    TPKE: 'Tpke',
    TURNPIKE: 'Tpke',
    TRL: 'Trl',
    TRAIL: 'Trl',
    SQ: 'Sq',
    SQUARE: 'Sq',
    EXT: 'Ext',
    PATH: 'Path',
    PIKE: 'Pike',
  }[tokens.pop()]
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|FLOOR|BLDG|REAR|LOT|ST|RD|AVE|DR|LN|CT)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Capitol Planning Region',
    state_code: 'CT',
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
  }
}

// The assessor emits text PDFs with direct-length zlib page streams. Decode
// those streams only, skipping JPEGs, drawing images and embedded fonts.
// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if (bytes[0] !== 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Bad zlib header')
  let pos = 16
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page')
    const i = pos >> 3,
      offset = pos & 7
    pos += n
    return (
      ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) &
      ((1 << n) - 1)
    )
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
  const out = new Uint8Array(250000)
  let sizeOut = 0
  function append(c) {
    if (sizeOut >= out.length || c === undefined)
      throw Error('Invalid or oversized assessor page')
    out[sizeOut++] = c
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
        Array.from({ length: 288 }, (_, i) =>
          i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8,
        ),
      )
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const sizes = []
      for (const i of [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
      ].slice(0, nc))
        sizes[i] = bits(3)
      const symbol = tree(sizes),
        lengths = []
      while (lengths.length < nl + nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          const n =
            k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7)
          for (let i = 0; i < n; i++)
            lengths.push(k === 16 ? lengths[lengths.length - 1] : 0)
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
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51,
          59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
        ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      for (let i = 0; i < size; i++) append(out[sizeOut - back])
    }
  } while (!final)
  let a = 1,
    b = 0
  for (const c of out.subarray(0, sizeOut)) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
    throw Error('Page checksum failed')
  return binary(out.subarray(0, sizeOut))
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096)
    s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// Hartford assessor's 2024 Grand List. Decode the single published report layout only.
function checkId(id) {
  if (
    typeof id !== 'string' ||
    !/^\d{3}-\d{3}-\d{3}$/.test(id) ||
    !/[1-9]/.test(id)
  )
    throw invalidSourceRecord;
  return id
}
function assessment(bytes, id) {
  checkId(id)
  const pdf = binary(bytes)
  const table = pdf.match(/70 beginbfchar ([^]*?)endbfchar/)?.[1]
  if (!pdf.startsWith('%PDF-1.7') || !table || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Unexpected street book')
  const chars = new Map(
    Array.from(table.matchAll(/<([A-F0-9]{4})> <([A-F0-9]{4})>/g), (m) => [
      m[1],
      String.fromCharCode(parseInt(m[2], 16)),
    ]),
  )
  const glyphs = Object.fromEntries(
    [...chars].map(([code, value]) => [value, code]),
  )
  if (chars.size !== 70) throw Error('Unexpected street book character map')
  function cells(t) {
    let line = ''
    for (const [, code, shift] of t.matchAll(/<([0-9A-F]{4})>|(-?[\d.]+)/g)) {
      if (code) line += chars.get(code) ?? '?'
      else if (+shift < -400) line += '|'
    }
    return line.split('|').map((s) => s.trim())
  }
  const prefix = '<' + glyphs[id[0]] + '>'
  let found,
    pages = 0
  for (const m of pdf.matchAll(
    /<<\s*\/Filter \/FlateDecode\s*\/Length (\d+)\s*>>\s*stream\n/g,
  )) {
    const start = m.index + m[0].length
    if (++pages > 706 || +m[1] > 50000) throw Error('Unexpected report size')
    const page = inflate(bytes.slice(start, start + Number(m[1])))
    const commands = page.matchAll(/([\d.]+) ([\d.]+) Tm\n\[(.*?)\] TJ/g)
    let y,
      fields,
      header = false
    for (const [, x, pos, t] of commands) {
      if (+pos < 75) {
        if (+x < 40) {
          const labels = cells(t)
          header =
            labels[0] === 'Parcel' &&
            labels[4] === 'Street Name' &&
            labels.at(-2) === '2024 GL Value' &&
            labels.at(-1) === '2024 GL Asmt'
        }
        continue
      }
      if (+x < 40 && t.startsWith(prefix)) {
        const row = cells(t)
        if (row[0] !== id) continue
        if (
          !header ||
          found ||
          fields ||
          row.length !== 3 ||
          !/^\d+$/.test(row[1])
        )
          throw invalidSourceRecord;
        y = +pos
        fields = { street: row[1] + ' ' + row[2] }
      }
      if (!fields || Math.abs(y - pos) > 0.4) continue
      const row = cells(t)
      if (+x > 550 && +x < 560) fields.use = row[0]
      if (+x > 780 && +x < 800) fields.market = row.at(-1)
      if (+x > 910 && +x < 930) {
        fields.assessed = row.at(-1)
        found = fields
        fields = null
      }
    }
    if (fields || !header) throw Error('Incomplete street book page')
  }
  if (pages !== 706 || !found)
    throw Error('Parcel missing or incomplete Grand List')
  function amount(s) {
    if (!/^[1-9]\d{0,2}(?:,\d{3})*$/.test(s ?? ''))
      throw Error('Invalid Grand List amount')
    return Number(s.replace(/,/g, ''))
  }
  const units = {
    '101 - ONE FAMILY': 1,
    '102 - TWO FAMILY': 2,
    '103 - THREE FAMILY': 3,
  }[found.use]
  if (!units) throw Error('Unsupported Grand List classification')
  const property = {
    parcel_identifier: id,
    property_type: 'Building',
    property_usage_type: 'Residential',
    number_of_units: units,
    property_legal_description_text: null,
  }
  const tax = {
    tax_year: 2024,
    property_market_value_amount: amount(found.market),
    property_assessed_value_amount: amount(found.assessed),
    property_building_amount: null,
    monthly_tax_amount: null,
    period_end_date: null,
    period_start_date: null,
  }
  if (tax.property_assessed_value_amount > tax.property_market_value_amount)
    throw invalidSourceRecord;
  return { property, site: address(found.street, null, null), tax }
}

async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, obj, key = type) {
    await writeJson(key, obj)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_source',
    )
  }
  const { name, request } = caps[0]
  const id = checkId(name.match(/^parcel-(.+)$/)?.[1])
  if (
    caps.length !== 1 ||
    request.method !== 'GET' ||
    request.url !== url ||
    request.multiValueQueryString ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const { property, site, tax } = assessment(readCaptureBytes(name), id)
  await writeJson('source_http_request_source', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request_source',
    input.capture_documents[name],
  )
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Hartford 2024 Grand List Street Book.pdf',
    original_url: url,
  })
  await link('property_has_file', 'property', 'file')
  await emit('tax', tax)
  await link('property_has_tax', 'property', 'tax')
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
