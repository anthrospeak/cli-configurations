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
      throw invalidSourceRecord;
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
    if (!row) throw invalidSourceRecord;
    const col = [
      160, 215, 303, 350, 410, 550, 615, 690, 780, 850, 940, 1010,
    ].findIndex((limit) => x < limit)
    if (col < 0 || (col === 4 && row.start !== y))
      throw invalidSourceRecord;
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
      throw invalidSourceRecord;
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
      throw invalidSourceRecord;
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
const clean = (s) => s.trim().toUpperCase().replace(/\s+/g, ' ')
const bad =
  /\b(?:UNKNOWN|UNNAMED|NO NAME|UNKN|NA|NOT APPLICABLE|UNDEVELOPED|NOT PROVIDED|TBA|PENDING|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|VARIOUS|MULTIPLE|NONE|NULL|NO ADDRESS|NO STREET|NOT AVAILABLE|NOT ASSIGNED|VACANT|TBD|UNK|PO BOX|N\/A)\b/
function streetParts(raw) {
  // Normalize possessive punctuation so the final S is not read as a directional.
  const tokens = raw
    .replace(/([A-Z])['`’]S\b/g, '$1S')
    .replace(/[`’]/g, "'")
    .replace(/\./g, '')
    .split(' ')
  const dir = /^(?:[NS][EW]?|[EW])$/
  const post =
    tokens.length > 2 && dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = {
    STREET: 'St',
    ST: 'St',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    ROAD: 'Rd',
    RD: 'Rd',
    DRIVE: 'Dr',
    DR: 'Dr',
    COURT: 'Ct',
    CT: 'Ct',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    LANE: 'Ln',
    LN: 'Ln',
    PLACE: 'Pl',
    PL: 'Pl',
    WAY: 'Way',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    TERRACE: 'Ter',
    TERR: 'Ter',
    MEWS: 'Mews',
    PASS: 'Pass',
    CORNER: 'Cor',
    HEIGHTS: 'Hts',
    LANDING: 'Lndg',
    WALK: 'Walk',
    COVE: 'Cv',
    PINES: 'Pnes',
    KNOLL: 'Knl',
    GLEN: 'Gln',
    HOLLOW: 'Holw',
    POINT: 'Pt',
    RUN: 'Run',
    HILL: 'Hl',
    TER: 'Ter',
    PARKWAY: 'Pkwy',
    PKWY: 'Pkwy',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    TRAIL: 'Trl',
    TRL: 'Trl',
    SQUARE: 'Sq',
    SQ: 'Sq',
    PATH: 'Path',
    LOOP: 'Loop',
    PIKE: 'Pike',
    TURNPIKE: 'Tpke',
    TPKE: 'Tpke',
    EXT: 'Ext',
  }
  const suffix = tokens.length > 1 ? suffixes[tokens.at(-1)] : null
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[A-Z0-9 '+-]+$/.test(name) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some((t) => dir.test(t)) ||
    /\b(?:APT|UNIT|SUITE|STE|REAR|LOT|BLDG|FLOOR|UNITS|UNKN|NA)\b/.test(name) ||
    (/ \d+$/.test(name) && !suffix) ||
    (!suffix &&
      tokens.length > 1 &&
      (!/^[A-Z' -]+$/.test(name) ||
        tokens.some((t) => suffixes[t]) ||
        tokens.some((t) =>
          /^(?:BACK|FRONT|SIDE|UPPER|LOWER|BASEMENT|REAR|FL|RM|BOX|BUILDING|DOOR|UNITS?|APARTMENT|SPACE|SHOP|TRAILER|PH|PENTHOUSE|[A-Z])$/.test(
            t,
          ),
        )))
  )
    throw invalidSourceRecord;
  return {
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
  }
}
function address(r) {
  const m =
    /^([1-9]\d{0,5}(?:[A-Z]| 1\/2| *- *[1-9]\d{0,5})?) ([^,]+?)(?:, (?:UNIT|SUITE|APT|STE) #?([A-Z0-9]+(?:-[A-Z0-9]+)?))?, ([A-Z ]+) MA (\d{5})$/.exec(
      clean(r.site),
    )
  if (
    !m ||
    m[4] !== 'PLYMOUTH' ||
    m[5] !== '02360' ||
    bad.test(m[2]) ||
    /^[\d-]|^R |\b(?:BLDG|LOT|REAR|UNIT|APT|SUITE|STE)\b/.test(m[2]) ||
    (m[3] &&
      (bad.test(m[3]) || /^(?:0+|NA|UNIT|APT|SUITE|STE|REAR)$/.test(m[3])))
  )
    throw invalidSourceRecord;
  const unit = m[3] || null
  const secondary = [
    ...clean(r.work).matchAll(
      /\b(?:UNIT|APT|SUITE|STE)\s+#?([A-Z]?\d+[A-Z]?)\b/g,
    ),
  ]
  if (secondary.some((x) => x[1] !== unit))
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Plymouth',
    state_code: 'MA',
    city_name: m[4],
    postal_code: m[5],
    plus_four_postal_code: null,
    street_number: m[1],
    ...streetParts(m[2]),
    unit_identifier: unit,
    route_number: null,
  }
}
function permit(r) {
  const work = clean(r.work)
  const trades = {
    'Electrical Permit': 'Electrical',
    'Gas Permit': 'GasInstallation',
    'Plumbing Permit': 'Plumbing',
    'Solar Permit': 'Solar',
    'Swimming Pool Permit': 'PoolSpaInstallation',
  }
  let type = trades[r.type] || 'GeneralBuilding'
  let action = null
  if (type === 'GeneralBuilding') {
    if (/\b(?:ROOFING|RE-?ROOF)\b/.test(work)) type = 'Roofing'
    else if (
      /\b(?:SIDING|WINDOWS?|DOORS?)\b/.test(work) &&
      r.type.endsWith('Express')
    )
      type = 'ExteriorOpeningsAndFinishes'
    else if (
      /^(?:RAZE|DEMOLISH) (?:THE )?(?:EXISTING )?(?:HOUSE|DWELLING|BUILDING)$/.test(
        work,
      )
    )
      type = 'Demolition'
    else if (
      r.type.endsWith('New Construction') &&
      /\b(?:DWELLING|SINGLE[- ]FAMILY|HOUSE)\b/.test(work)
    )
      type = 'ResidentialConstruction'
  }
  if (type === 'Demolition') action = 'Remove'
  else if (/\b(?:REPLACE|REPLACEMENT|REPLACING|RE-?ROOF)\b/.test(work))
    action = 'Replacement'
  else if (/^REPAIR\b/.test(work)) action = 'Repair'
  else if (/\b(?:RENOVATE|RENOVATIONS?|ALTERATIONS?|REMODEL)\b/.test(work))
    action = 'Alteration'
  else if (
    r.type.endsWith('New Construction') ||
    /^(?:INSTALL|INSTALLATION)\b/.test(work)
  )
    action = 'New'
  return {
    permit_number: r.id,
    permit_issue_date: r.issued,
    improvement_type: type,
    improvement_action: action,
    improvement_status: 'Permitted',
    fee: r.fee,
    completion_date: null,
    contractor_type: null,
  }
}
async function mapPreparedRecord({
  input,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const [cap] = input.captures.captures
  const req = cap?.request
  if (
    input.captures.captures.length !== 1 ||
    cap.name !== 'archive' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    Object.keys(req.multiValueQueryString || {}).length
  )
    throw invalidSourceRecord;
  const r = parse(await readCaptureBytes('archive')).get(
    input.captures.request_identifier,
  )
  if (!r) throw Error('Missing selected permit')
  const site = address(r)
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.archive,
  )
  await emit('property_improvement', permit(r))
  await emit('normalized_address', site)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await emit('file', {
    name: 'Plymouth permits issued March 2026.pdf',
    original_url: url,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (/^\d+[A-Z]?(?:-[A-Z0-9]+){3}$/.test(r.parcel) && /[1-9]/.test(r.parcel)) {
    await emit('parcel', { parcel_identifier: r.parcel })
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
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
