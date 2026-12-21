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
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9]+(?:-[A-Z0-9]+)*)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const route = /^(?:HWY|HIGHWAY) ([1-9]\d*[A-Z]?)$/.exec(parts.join(' '))
  const street_suffix_type = route ? null : suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (parts.slice(0, -1).some((word, i) => !route && suffix[word] && /^\d/.test(parts[i + 1])))
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    (!route && !street_suffix_type) ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /(?:^| )([A-Z]|\d+)-([A-Z]|\d+)(?: |$)/.test(line) ||
    /\b(?:BLDG|BUILDING|FLOOR|ROOM|FL|APARTMENT|SUITES|UNITS|NO NAME|UNDEFINED|NOT FOUND)\b/.test(
      street_name,
    ) ||
    (!route && /\b\d+\b/.test(street_name)) ||
    /\b(?:NA|UNKNOWN|UNK|TBD|MISSING|PLACEHOLDER|REDACTED|WITHHELD|TEST|NOT ASSIGNED|NO SITUS|VARIOUS|AND|OR|STE|SUITE|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD|TBA|UNK|UNASSIGNED|REDACTED|MISSING)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Anderson',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: route?.[1] || null,
  }
}
const host = 'https://www.andersoncountysc.org'
const directory = host + '/work-live/for-businesses/building-codes/'
const months =
  'January February March April May June July August September October November December'.split(' ')
function reportType(path, month) {
  if (typeof path !== 'string') return null
  const [y, m] = month.split('-')
  const match =
    /^\/wp-content\/uploads\/\d{4}\/\d\d\/([A-Za-z]+)-(\d{4})-(Residential|Commercial)-Buil(?:di|id)ng-Permits-Issued(?:-\d+)?-?\.pdf$/.exec(
      path,
    )
  return match && match[1] === months[+m - 1] && match[2] === y ? match[3] : null
}
function binary(b) {
  let s = ''
  for (let i = 0; i < b.length; i += 4096) s += String.fromCharCode(...b.subarray(i, i + 4096))
  return s
}
// The county's spreadsheet export places each cell in a translated clipping
// rectangle. Read its Type0 font map and concatenate the individual text runs.
function cells(bytes) {
  if (bytes.length > 4000000) throw Error('Oversized permit report')
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Invalid report')
  const streams = new Map()
  for (const m of pdf.matchAll(
    /\b(\d+) 0 obj<<\/Length (\d+)\/Filter\/FlateDecode>>\s*stream\r?\n/g,
  )) {
    const start = m.index + m[0].length,
      end = start + Number(m[2])
    if (streams.has(m[1]) || !/^\s*endstream/.test(pdf.slice(end))) throw Error('Invalid stream')
    streams.set(m[1], bytes.subarray(start, end))
  }
  const read = (id) => binary(inflate(streams.get(id)))
  const fonts = new Map()
  for (const m of pdf.matchAll(/\/BaseFont\/(\w+)\+[^\r\n]*?\/ToUnicode (\d+) 0 R/g)) {
    const map = new Map()
    for (const field of read(m[2]).matchAll(/<([0-9A-F]{4})><([0-9A-F]{4})>/gi)) {
      map.set(parseInt(field[1], 16), String.fromCharCode(parseInt(field[2], 16)))
    }
    if (fonts.has(m[1])) throw Error('Conflicting font definition')
    fonts.set(m[1], map)
  }
  const pages = [
    ...pdf.matchAll(/\/Type\/Page\/Parent \d+ 0 R\/Contents (\d+) 0 R\/MediaBox\[0 0 792 612\]/g),
  ]
  if (!pages.length || pages.length !== Number(/\/Type\/Pages\/Count (\d+)/.exec(pdf)?.[1]))
    throw Error('Incomplete permit PDF')
  const rows = []
  for (const page of pages) {
    const content = read(page[1])
    const lines = new Map()
    let runs = 0
    for (const cell of content.matchAll(
      /1 0 0 1 ([-.\d]+) ([-.\d]+) cm BT ([\s\S]*?)ET(?: q 0 0 0 RG [^Q]* Q)? Q Q/g,
    )) {
      const [, x, y, text] = cell
      const font = fonts.get(/\/(\w+) [\d.]+ Tf/.exec(text)?.[1])
      if (!font) throw Error('Unsupported cell encoding')
      let value = ''
      for (const match of text.matchAll(/\(((?:[^()\\]|\\[\s\S])*)\) Tj/g)) {
        const data = match[1].replace(/\\([0-7]{3}|[()\\])/g, (_, s) =>
          s.length === 3 ? String.fromCharCode(parseInt(s, 8)) : s,
        )
        for (let i = 0; i < data.length; i += 2) {
          const c = font.get(data.charCodeAt(i) * 256 + data.charCodeAt(i + 1))
          if (!c || c === '\uffff') throw Error('Unknown glyph')
          value += c
        }
        runs++
      }
      if (!lines.has(y)) lines.set(y, [])
      lines.get(y).push({ x: Number(x), value: value.trim() })
    }
    if (!runs || runs !== (content.match(/ Tj/g) || []).length || content.includes(' TJ'))
      throw Error('Incomplete report text')
    for (const line of lines.values()) rows.push(line.sort((a, b) => a.x - b.x).map((c) => c.value))
  }
  return rows
}
function records(bytes, month, type) {
  const [title, headers, ...rows] = cells(bytes)
  const [y, m] = month.split('-')
  const res = type === 'Residential'
  const columns = res
    ? 'Record #|Document Title|Select Project Description|Date Issued|Contractor|Building Construction Valuation|Project Address|Project Tax Map # (TMS)'
    : 'Record #|Record Type|Date Issued|Proposed Use|Contractor|Total Construction Valuation|Project Address|Project Tax Map # (TMS)'
  if (
    title.join('') !==
      months[+m - 1] + ' ' + y + ' - ' + type + ' Building Permits Issued (' + rows.length + ')' ||
    headers.join('|').replace(/ +/g, ' ') !== columns
  )
    throw invalidSourceRecord;
  const result = new Map()
  for (const row of rows) {
    const [number, kind, , , contractor, valuation, street, tms] = row
    const date = /^(\d\d?)\/(\d\d?)\/(\d{4})(?: \d{1,2}:\d\d)?$/.exec(row[res ? 3 : 2])
    const issued = date && date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0')
    if (
      row.length !== 8 ||
      !validDate(issued) ||
      !issued.startsWith(month) ||
      result.has(number) ||
      !/^[RC]BP-\d\d-\d+$/.test(number) ||
      number[0] !== type[0] ||
      kind !== type + ' Building Permit'
    )
      throw invalidSourceRecord;
    result.set(number, {
      number,
      issued,
      kind,
      description: row[res ? 2 : 3],
      contractor,
      valuation,
      street,
      tms,
      res,
    })
  }
  return result
}
function selected(row, issued) {
  if (!row || row.issued !== issued) throw invalidSourceRecord;
  const { street, tms } = row
  const text = street
    .toUpperCase()
    .replaceAll('.', '')
    .replace(/\s*[,;]\s*/g, ' ')
    .replace(/ +/g, ' ')
    .trim()
  const tail = /^(.+) SC (296\d\d)(?:-(\d{4}))?$/.exec(text)
  let address
  if (!tail) address = siteAddress(text)
  else {
    // Only one split may yield both a complete numbered street and locality.
    const words = tail[1].split(' ')
    const options = []
    for (let i = 2; i < words.length; i++) {
      const city = words.slice(i).join(' ')
      if (
        !/^[A-Z][A-Z '-]+$/.test(city) ||
        /\b(?:NA|UNKNOWN|TBD|TBA|UNASSIGNED|UNAVAILABLE|NONE|NULL|MISSING|UNIT|SUITE|APT|STE|MULTIPLE|BOX|VARIOUS|UNK|BLDG|BUILDING|FLOOR|ROOM|FL|APARTMENT|REDACTED|WITHHELD|TEST|SC|N|S|E|W|NW|NE|SW|SE)\b/.test(
          city,
        )
      )
        continue
      try {
        const site = siteAddress(words.slice(0, i).join(' '))
        options.push({
          ...site,
          city_name: city,
          postal_code: tail[2],
          plus_four_postal_code: tail[3] || null,
        })
      } catch {}
    }
    if (options.length !== 1) throw Error('Invalid locality or unit')
    address = options[0]
  }
  // Do not link partial, placeholder or multiple project tax map references.
  const pin =
    /^(?:\d{8,10}|\d{1,3}-\d\d-\d\d-\d{3}|\d{1,3} \d\d \d\d \d{3})$/.test(tms) && /[1-9]/.test(tms)
      ? tms.replace(/[- ]/g, '')
      : null
  return { address, pin }
}
function checked(number, issued, path) {
  if (typeof number !== 'string' || !/^[RC]BP-\d\d-\d+$/.test(number) || !validDate(issued))
    throw Error('Expected permit number and issue date')
  const type = reportType(path, issued.slice(0, 7))
  if (!type || number[0] !== type[0]) throw Error('Wrong permit report')
  return type
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const req = caps[0]?.request
  if (
    caps.length !== 1 ||
    req?.method !== 'GET' ||
    !req.url.startsWith(host + '/') ||
    Object.keys(req.multiValueQueryString || {}).length
  )
    throw Error('Invalid permit evidence')
  const number = input.captures.request_identifier
  const issued = /^issued-(\d{4}-\d\d-\d\d)$/.exec(caps[0].name)?.[1]
  const type = checked(number, issued, req.url.slice(host.length))
  const row = records(await readCaptureBytes(caps[0].name), issued.slice(0, 7), type).get(number)
  const { address, pin } = selected(row, issued)
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++seq, from, to })
  const source = 'source_http_request'
  await writeJson(source, req)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents[caps[0].name],
  )
  async function emit(key, value) {
    await writeJson(key, value)
    await link(key + '_has_source_http_request', key, source)
  }
  const permit = 'property_improvement'
  const owner = /^OWNER\s*\/\s*BUILDER$/i.test(row.contractor)
  await emit(permit, {
    permit_number: number,
    permit_issue_date: issued,
    improvement_type: row.res ? 'ResidentialConstruction' : 'CommercialConstruction',
    improvement_action: /^New\b/i.test(row.description) ? 'New' : null,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
    ...(owner ? { is_owner_builder: true } : {}),
  })
  await emit('normalized_address', address)
  await link('property_improvement_has_address', permit, 'normalized_address')
  if (pin) {
    await emit('parcel', { parcel_identifier: pin })
    await link('parcel_has_property_improvement', 'parcel', permit)
    const prop = {
      parcel_identifier: pin,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    }
    await emit('property', prop)
    await link('property_has_property_improvement', 'property', permit)
  }
  await emit('file', {
    name: 'Anderson County ' + type + ' Building Permits Issued ' + issued.slice(0, 7),
    original_url: req.url,
    file_format: 'pdf',
    document_type: 'BuildingPermit',
  })
  await link('property_improvement_has_file', permit, 'file')
  if (
    !owner &&
    /\b(?:LLC|INC|CORP|CORPORATION|COMPANY|CONSTRUCTION|HOMES|BUILDERS)\.?$/i.test(
      row.contractor,
    ) &&
    !/\b(?:UNKNOWN|NONE|TBD|MULTIPLE|DBA|OWNER)\b|[;/]/i.test(row.contractor)
  ) {
    await emit('company', { name: row.contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', permit, 'company')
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
