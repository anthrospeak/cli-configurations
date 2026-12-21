const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  VISTA: 'Vis',
  PLAZA: 'Plz',
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
  TRACE: 'Trce',
  ALLEY: 'Aly',
  SQUARE: 'Sq',
  POINT: 'Pt',
  EXTENSION: 'Ext',
  COVE: 'Cv',
}
function address(street, city, state, zip, unit = '') {
  const line = clean(street).replace(/\./g, '')
  const secondary = /^(.+) (?:SUITE |STE |APT |UNIT |#)\s*([A-Z0-9-]+)$/.exec(
    line,
  )
  if (
    secondary &&
    clean(unit) &&
    secondary[2] !== clean(unit).replace(/^#/, '')
  )
    throw invalidSourceRecord;
  const parts = (secondary ? secondary[1] : line).split(' ')
  const unitId = secondary ? secondary[2] : clean(unit).replace(/^#/, '')
  const placeholder =
    /\b(?:UNK|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNDEFINED|NOT APPLICABLE|NO STREET|UNDETERMINED|NOT PROVIDED|NO NAME)\b/
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix =
    suffixes[last] ||
    Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    (clean(city) && typeof city !== 'string') ||
    (clean(city) && !/^[A-Z][A-Z '-]*$/.test(clean(city))) ||
    placeholder.test(clean(city)) ||
    placeholder.test(line) ||
    !/^[A-Z0-9 '-]+$/.test(parts.join(' ')) ||
    !/[A-Z]/.test(parts.join(' ')) ||
    / (?:AND|OR) |\b(?:PO BOX|P O BOX)\b/.test(line) ||
    (unitId && (!/^[A-Z0-9-]+$/.test(unitId) || placeholder.test(unitId))) ||
    /^(?:00000|99999)/.test(zip) ||
    !/^[A-Z]{2}$/.test(state) ||
    (clean(zip) && !/^\d{5}(?:-?\d{4})?$/.test(zip)) ||
    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw invalidSourceRecord;
  const plus = clean(zip).replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unitId || null,
    city_name: clean(city) || null,
    state_code: state,
    postal_code: clean(zip).slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}

// Bounded DEFLATE decoder for the PDF page streams in the standalone CLI runtime.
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

// The county replaces this report each month. Fail closed when the period or layout changes.
function report(month) {
  if (month !== '2026-11') throw Error('No verified issue report for ' + month)
  return 'https://moorecountync.gov/DocumentCenter/View/7146/Nov-2026-Building-Permits-Issued-Report-PDF'
}
function latin(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096)
    s += String.fromCharCode(...bytes.subarray(i, i + 4096))
  return s
}
function extract(bytes, month) {
  report(month)
  if (bytes.length > 2000000) throw Error('Unexpected report size')
  const pdf = latin(bytes)
  if (
    !pdf.startsWith('%PDF-') ||
    !pdf.trimEnd().endsWith('%%EOF') ||
    !pdf.includes('/N 2/')
  )
    throw Error('Expected two-page PDF')
  const pages = [...pdf.matchAll(/\/Contents(\[[\d R]+\]| \d+ 0 R)\/CropBox/g)]
  if (pages.length !== 2) throw Error('Missing permit pages')
  const seen = new Set(),
    rows = []
  for (const [page, match] of pages.entries()) {
    const content = [...match[1].matchAll(/(\d+) 0 R/g)]
      .map(([, id]) => {
        const entry = new RegExp(
          '(?:^|[\\r\\n])' +
            id +
            ' 0 obj\\s*<</Filter/FlateDecode/Length (\\d+)>>stream\\r?\\n',
        ).exec(pdf)
        if (!entry) throw Error('Unsupported page stream')
        const start = entry.index + entry[0].length,
          end = start + Number(entry[1])
        if (!/^\s*endstream/.test(pdf.slice(end)))
          throw Error('Incomplete PDF stream')
        const compressed = bytes.subarray(start, end),
          raw = inflate(compressed)
        let a = 1,
          b = 0
        for (const c of raw) {
          a = (a + c) % 65521
          b = (b + a) % 65521
        }
        if (
          b * 65536 + a !==
          compressed.slice(-4).reduce((sum, c) => sum * 256 + c, 0)
        )
          throw Error('Damaged page stream')
        return latin(raw)
      })
      .join('')
    // The first project follows a relative text move from the parcel heading.
    if (
      !page &&
      ![
        'PROJ DESC',
        'LOCATION',
        'TOWN/CITY',
        'EST VALUE',
        'APP#',
        'PERMIT ISSUED',
        'DESC OF WORK',
        'PARCEL ID',
      ].every((h) => content.includes('(' + h + ')'))
    )
      throw invalidSourceRecord;
    const start = page ? content : content.split('-108.7593 -1.4444 TD')[1]
    if (!start) throw Error('Missing first project')
    const blocks = start.split(/0 6\.48 -6\.48 0 [\d.]+ 19\.32 Tm/)
    if (page) blocks.shift()
    if (blocks.length !== (page ? 31 : 52))
      throw Error('Incomplete monthly report')
    for (const block of blocks) {
      // Columns in the rotated spreadsheet. A clipped last character may be in its own text run.
      const cells = [{ x: 19.32, values: [] }]
      for (const m of block.matchAll(
        /0 (?:6\.48|7\.2) -(?:6\.48|7\.2) 0 [\d.]+ ([\d.]+) Tm|\(((?:\\.|[^()\\])*)\)/g,
      )) {
        if (m[1]) cells.push({ x: Number(m[1]), values: [] })
        else
          cells[cells.length - 1].values.push(m[2].replace(/\\([()\\])/g, '$1'))
      }
      const col = (lo, hi) =>
        cells.filter((c) => c.x >= lo && c.x < hi).flatMap((c) => c.values)
      const kind = cells[0].values[0]
      const street = [...cells[0].values.slice(1), ...col(100, 176)]
        .join('')
        .trim()
      const city = col(176, 238),
        app = col(280, 303).join(''),
        pin = col(728, 758).join('')
      const field = col(318, 322)[0] || ''
      const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(field)
      if (
        !date ||
        !kind ||
        col(280, 303).length > 2 ||
        col(318, 322).filter((x) => /^\d+\/\d+\/\d{4}$/.test(x)).length !== 1 ||
        city.length !== 1 ||
        !/^(?!00000)\d{5}$/.test(app) ||
        seen.has(app)
      )
        throw invalidSourceRecord;
      const issued =
        date[3] +
        '-' +
        date[1].padStart(2, '0') +
        '-' +
        date[2].padStart(2, '0')
      if (!validDate(issued) || issued.slice(0, 7) !== month)
        throw Error('Unexpected issue month')
      seen.add(app)
      rows.push({
        permit_number: app,
        issued,
        kind,
        street,
        city: city[0],
        pin,
      })
    }
  }
  return rows
}
function permit(row) {
  const { permit_number, issued, kind, street, city, pin } = row
  if (
    !/^(?!0+$)\d{1,8}$/.test(pin) ||
    !city ||
    !street ||
    /\bLOT\s*\d*\b/.test(street)
  )
    throw invalidSourceRecord;
  const addr = { ...address(street, city, 'NC', ''), county_name: 'Moore' }
  // Project labels can end at the printed column boundary.
  const project = kind.replace(/^MUNICIPAL /, '')
  let type = 'GeneralBuilding',
    action = null
  if (project === 'NEW SINGLE FAMILY DWELLI' || project === 'NEW COMMERCIAL')
    action = 'New'
  if (project === 'SFD ADDITION') action = 'Addition'
  if (project.includes('RENOVATION') || project === 'COMMERCIAL RE')
    action = 'Alteration'
  if (project === 'RES: DEMOLITION') action = 'Remove'
  if (
    /^(?:SFD$|SFD RENOVATION|NEW SINGLE FAMILY DWELLI|MODULAR RESID)/.test(
      project,
    )
  )
    type = 'ResidentialConstruction'
  else if (project.includes('COMMERCIAL')) type = 'CommercialConstruction'
  else if (project === 'SFD ADDITION') type = 'BuildingAddition'
  else if (project === 'MANUFACTURED HOME') type = 'MobileHomeRV'
  else if (project === 'RES: DEMOLITION') type = 'Demolition'
  else if (project === 'RES: DOCKS AND PIERS') type = 'DockAndShore'
  else if (project === 'POOL') type = 'PoolSpaInstallation'
  else if (
    !/^(?:DECK \/ PORCH|SHED \/ UTILITY|DETACHED GARA(?:GE)?|ENCAPSULATION|SIGN)$/.test(
      project,
    )
  )
    throw Error('Unsupported project')
  return {
    addr,
    pin,
    facts: {
      permit_number,
      permit_issue_date: issued,
      improvement_type: type,
      improvement_status: 'Permitted',
      improvement_action: action,
      contractor_type: null,
      completion_date: null,
    },
  }
}
function selected(bytes, number, issued) {
  const row = extract(bytes, issued.slice(0, 7)).find(
    (r) => r.permit_number === number && r.issued === issued,
  )
  if (!row) throw invalidSourceRecord;
  return permit(row)
}
async function mapPreparedRecord({
  input,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const [c, extra] = input.captures.captures
  const m = /^permit-(\d{4}-\d\d-\d\d)-(\d{5})$/.exec(c?.name)
  if (
    extra ||
    !m ||
    !validDate(m[1]) ||
    c.request.method !== 'GET' ||
    c.request.url !== report(m[1].slice(0, 7)) ||
    Object.keys(c.request.multiValueQueryString ?? {}).length
  )
    throw Error('Expected exactly one Moore County issue report')
  const { addr, pin, facts } = selected(
    readCaptureBytes(c.name),
    m[2].toUpperCase(),
    m[1],
  )
  let n = 0
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + ++n })
  await writeJson('source_http_request', c.request)
  if (input.capture_documents?.[c.name])
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents[c.name],
    )
  async function entity(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await entity('file', {
    name: 'Moore County issued permits ' + m[1].slice(0, 7),
    file_format: 'pdf',
    original_url: c.request.url,
  })
  await entity('normalized_address', addr)
  await entity('property_improvement', facts)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (pin) {
    await entity('parcel', { parcel_identifier: pin })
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
