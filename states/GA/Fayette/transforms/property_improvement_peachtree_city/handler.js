// Bounded DEFLATE decoder for the PDF page streams in the standalone CLI runtime.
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

// Peachtree City monthly permit reports, linked from /289/Permits.
// DocumentCenter IDs identify published reports, never individual permits.
const months =
  'January February March April May June July August September October November December'.split(' ')
const reports = [28288, 28421, 28567, 28834, 28965, 29082, 29230, 29310, 29449, 29572]
function reportURL(month) {
  const i = Number(month.slice(5)) - 1
  if (!month.startsWith('2026-') || !reports[i]) throw Error('No supported report for ' + month)
  return (
    'https://www.peachtree-city.org/DocumentCenter/View/' + reports[i] + '/' + months[i] + '-2026'
  )
}
const permitPattern = /^P[A-Z]{1,8}\d\d-\d{4,5}$/
const clean = (s) => s.trim().replace(/\s+/g, ' ')
const kinds = {
  'Residential New Single Family': ['ResidentialConstruction', 'New'],
  'Residential Deck': ['ResidentialConstruction', null],
  'Residential Addition': ['BuildingAddition', 'Addition'],
  'Commercial Addition': ['BuildingAddition', 'Addition'],
  'Residential Alteration': ['ResidentialConstruction', 'Alteration'],
  'Commercial Alteration': ['CommercialConstruction', 'Alteration'],
  'Commercial New': ['CommercialConstruction', 'New'],
  'Residential Pool': ['PoolSpaInstallation', null],
  'Commercial Pool': ['PoolSpaInstallation', null],
  'Accessory Building': ['GeneralBuilding', null],
  'Accessory Structure less than 200 sf': ['GeneralBuilding', null],
  Demolition: ['Demolition', 'Remove'],
}
function situs(text) {
  const m =
    /^([1-9]\d{0,5}) ([A-Z0-9 .'-]+?)(?: (?:UNIT STE |UNIT |APT |STE |SUITE |#)([A-Z0-9-]+))?$/.exec(
      clean(text.toUpperCase()),
    )
  if (
    !m ||
    !/[A-Z]/.test(m[2]) ||
    /\b(?:NONE|UNK|NULL|TBD|UNASSIGNED|NO ADDRESS|UNKNOWN|UNNAMED|VACANT|APT|SUITE|STE|UNIT|BLDG|LOT|P O BOX|PO BOX)\b/.test(
      m[2],
    ) ||
    /\b(?:NONE|UNKNOWN|NULL|UNK|TBD|0+)\b/.test(m[3] || '')
  )
    throw invalidSourceRecord;
  const words = m[2].split(' '),
    dirs = /^(?:N|S|E|W|NE|SE|NW|SW)$/
  const pre = words.length > 2 && dirs.test(words[0]) ? words.shift() : null
  const post = words.length > 2 && dirs.test(words.at(-1)) ? words.pop() : null
  const types = {
    LANE: 'Ln',
    CIRCLE: 'Cir',
    DRIVE: 'Dr',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    STREET: 'St',
    ROAD: 'Rd',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    BOULEVARD: 'Blvd',
    PLACE: 'Pl',
  }
  const last = words.at(-1),
    route = /^(?:HWY|HIGHWAY) (\d+)$/.exec(words.join(' '))
  const suffix =
    words.length > 1
      ? types[last] ||
        'Rd St Dr Ln Ct Way Trl Ter Hls Hl Cir Ave Vlg Pkwy Pl Vis Trce Blvd Sq Pt Crk Grv Path Trak Pkwy Bnd Xing Mnr Run Lndg Cv Pass Vw Gln Loop Rdg Walk'
          .split(' ')
          .find((t) => t.toUpperCase() === last)
      : null
  if (suffix) words.pop()
  else if (words.length > 1 && /\d/.test(last) && !route) throw Error('Ambiguous unit')
  // The header address belongs to the city office. The location box supplies street only.
  return {
    country_code: 'US',
    state_code: 'GA',
    county_name: 'Fayette',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: words.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: route?.[1] || null,
  }
}
// This form uses a subset of Arial with sequential ASCII glyphs beginning at 3.
// Require the decoded captions and use only the fields at their labeled positions.
function form(stream) {
  const cells = []
  for (const m of stream.matchAll(/BT \/FNT([012]) [\d.]+ Tf ([\d.]+) ([\d.]+) Td (.*?) ET/gs)) {
    let value = ''
    for (const [, hex] of m[4].matchAll(/<([A-F0-9]+)>/g)) {
      if (hex.length % 4) throw Error('Incomplete form glyph')
      for (let i = 0; i < hex.length; i += 4)
        value += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16) + 29)
    }
    cells.push({ x: +m[2], y: +m[3], value: value.trim() })
  }
  const anchor = cells.find((c) => c.value === 'Issued:')
  if (!anchor) {
    // Some long permits continue onto a second page ending in the signature block.
    if (
      cells.some((c) => c.value.startsWith('Building Department Representative')) &&
      !cells.some((c) => permitPattern.test(c.value) || c.value === 'LOCATION')
    )
      return null
    throw Error('Missing issue date label')
  }
  const dy0 = anchor.y - 674.2568
  function cell(x, y, dx = 1, dy = 1) {
    y += dy0
    const hits = cells.filter((c) => Math.abs(c.x - x) < dx && Math.abs(c.y - y) < dy)
    if (hits.length > 1) throw Error('Ambiguous form cell')
    return hits[0]?.value || ''
  }
  const number = cell(479, 691, 65),
    type = cell(228, 665, 110),
    issued = cell(506, 674),
    owner = cell(523, 505, 1, 5)
  if (
    !permitPattern.test(number) ||
    cell(242, 758) !== 'PEACHTREE CITY' ||
    cell(38, 606) !== 'LOCATION' ||
    cell(410, 606) !== 'CONTRACTOR' ||
    cell(32, 551, 1, 2) !== 'PID:' ||
    cell(474, 674) !== 'Issued:' ||
    cell(413, 505, 1, 5) !== 'Work Done By Owner?:' ||
    !['YES', 'NO'].includes(owner) ||
    !/^\d\d\/\d\d\/\d{4}$/.test(issued)
  )
    throw invalidSourceRecord;
  const day = issued.slice(6) + '-' + issued.slice(0, 2) + '-' + issued.slice(3, 5)
  const site = cell(32, 581, 1, 2),
    pin = cell(58, 551, 1, 2)
  const contractor = cell(413, 577, 1, 2),
    phone = cell(450, 534, 1, 3),
    email = cell(450, 520, 1, 3)
  const zoning = cell(182, 551, 8, 2)
  const subdivision = cell(58, 567, 1, 2)
  return {
    number,
    type,
    day,
    site,
    pin,
    zoning,
    subdivision,
    contractor,
    phone,
    email,
    owner: owner === 'YES',
  }
}
// Some editions place an array of content references inside an object stream.
function indirectArray(pdf, bytes, ref) {
  const objects =
    /\/Filter\/FlateDecode\/First (\d+)\/Length (\d+)\/N (\d+)\/Type\/ObjStm>>stream\r?\n/g
  let match
  while ((match = objects.exec(pdf))) {
    const start = objects.lastIndex,
      end = start + Number(match[2])
    const text = Buffer.from(inflate(bytes.subarray(start, end))).toString()
    const first = Number(match[1]),
      table = text.slice(0, first).trim().split(/\s+/)
    if (table.length !== Number(match[3]) * 2) throw Error('Invalid PDF object index')
    for (let i = 0; i < table.length; i += 2) {
      if (table[i] !== ref) continue
      const value = text
        .slice(
          first + Number(table[i + 1]),
          i + 3 < table.length ? first + Number(table[i + 3]) : text.length,
        )
        .trim()
      if (!/^\[(?:\d+ 0 R\s*)+\]$/.test(value)) throw Error('Expected a contents array')
      return value
    }
    objects.lastIndex = end
  }
  throw Error('Missing permit page')
}
function parse(bytes, month) {
  if (bytes.length > 4000000) throw Error('Oversized permit report')
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Invalid monthly report')
  const streams = new Map()
  const pattern = /\b(\d+) 0 obj\s*<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r?\n/g
  let m
  while ((m = pattern.exec(pdf))) {
    const start = pattern.lastIndex
    pattern.lastIndex += Number(m[2])
    if (streams.has(m[1]) || pattern.lastIndex > bytes.length) throw Error('Invalid PDF stream')
    streams.set(m[1], bytes.subarray(start, pattern.lastIndex))
  }
  const forms = new Map(),
    summary = []
  const pages = [...pdf.matchAll(/\/Contents\s*(\[(?:\d+ 0 R\s*)+\]|\d+ 0 R)/g)]
  // An incremental PDF save may repeat the unchanged index page references.
  const original = Number(/\/Linearized [^>]*?\/N (\d+)/.exec(pdf)?.[1])
  const unique = [...new Set(pages.map((m) => m[1]))]
  if (
    !original ||
    unique.length > 150 ||
    !(pages.length === original || pages.length - unique.length === original)
  )
    throw Error('Unexpected PDF page layout')
  for (let refs of unique) {
    if (!refs.startsWith('[') && !streams.has(refs.split(' ')[0]))
      refs = indirectArray(pdf, bytes, refs.split(' ')[0])
    let page = ''
    for (const [, ref] of refs.matchAll(/(\d+) 0 R/g)) {
      const stream = streams.get(ref)
      if (!stream) throw Error('Missing page content')
      page += Buffer.from(inflate(stream)).toString()
    }
    if (page.includes('/FNT0')) {
      const row = form(page)
      if (!row) continue
      if (forms.has(row.number) || !validDate(row.day) || row.day.slice(0, 7) !== month)
        throw invalidSourceRecord;
      forms.set(row.number, row)
    } else {
      const chunks = []
      for (const text of page.matchAll(/\[[^\]]*\]\s*TJ|\([^()]*\)\s*Tj/g)) {
        const chunk = [...text[0].matchAll(/\(([^()]*)\)/g)].map((m) => m[1]).join('')
        if (clean(chunk)) chunks.push(clean(chunk))
      }
      summary.push(...chunks)
    }
  }
  const flat = summary.join('').replace(/\s+/g, '')
  const index =
    flat.match(/\d{1,2}\/\d{1,2}\/\d{4}[A-Za-z0-9&.-]{3,55}?P[A-Z]{1,8}\d\d-\d{4}/g) || []
  if (
    !forms.size ||
    forms.size !== index.length ||
    !flat.includes('PermitNumberAddress') ||
    !flat.includes('Date')
  )
    throw invalidSourceRecord;
  for (const [n, row] of forms) {
    const [y, m, d] = row.day.split('-')
    const date = Number(m) + '/' + Number(d) + '/' + y
    const key = (date + row.type + n + row.site).replace(/\s+/g, '')
    const j = summary.indexOf(n)
    const mismatch =
      j >= 0 &&
      (![1, 2, 3].some((k) => summary.slice(j + 1, j + 1 + k).join(' ') === clean(row.site)) ||
        ![1, 2, 3].some(
          (k) => summary.slice(j - k, j).join(' ') === row.type && summary[j - k - 1] === date,
        ))
    // The form clips long subdivision names. Only map complete names
    // independently repeated in the index subdivision column.
    const subIndex = [1, 2, 3].find(
      (k) => summary.slice(j + 1, j + 1 + k).join(' ') === clean(row.site),
    )
    if (
      j < 0 ||
      !subIndex ||
      summary[j + 1 + subIndex] !== row.subdivision ||
      /^(?:N\/A|NONE|UNKNOWN|SECTION |LOT )/.test(row.subdivision)
    )
      row.subdivision = ''
    if (mismatch || flat.split(key).length !== 2) row.error = 'Index and form disagree'
  }
  return forms
}
function select(forms, number, day) {
  const row = forms.get(number)
  if (!row || row.day !== day || row.error)
    throw invalidSourceRecord;
  if (!Object.hasOwn(kinds, row.type)) throw invalidSourceRecord;
  if (row.pin && !/^\d{4}[A-Z0-9 ]{1,2}[A-Z0-9]{3,6}$/.test(row.pin))
    throw invalidSourceRecord;
  return { row, address: situs(row.site) }
}
async function mapPreparedRecord({ input, writeJson, writeRelationship, readCaptureBytes }) {
  const [capture, extra] = input.captures.captures
  const day = /^issued-(\d{4}-\d\d-\d\d)$/.exec(capture?.name)?.[1],
    number = input.captures.request_identifier
  if (
    extra ||
    !validDate(day) ||
    !permitPattern.test(number) ||
    capture.request.method !== 'GET' ||
    capture.request.url !== reportURL(day.slice(0, 7)) ||
    Object.keys(capture.request).some((k) => !['method', 'url'].includes(k))
  )
    throw invalidSourceRecord;
  const { row, address } = select(
    parse(readCaptureBytes(capture.name), day.slice(0, 7)),
    number,
    day,
  )
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  const source = 'source_http_request'
  await writeJson(source, capture.request)
  const doc = input.capture_documents?.[capture.name]
  if (doc) await link('source_http_request_has_source_document', source, doc)
  async function emit(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, source)
  }
  const permit = 'property_improvement'
  const [improvement_type, improvement_action] = kinds[row.type]
  await emit(permit, {
    permit_number: number,
    permit_issue_date: day,
    improvement_type,
    improvement_action,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
    is_owner_builder: row.owner,
  })
  await emit('normalized_address', address)
  await link('property_improvement_has_address', permit, 'normalized_address')
  if (row.pin) {
    await emit('parcel', { parcel_identifier: row.pin })
    await link('parcel_has_property_improvement', 'parcel', permit)
    const property = {
      parcel_identifier: row.pin,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    }
    if (row.subdivision) property.subdivision = row.subdivision
    if (
      /^[A-Z][A-Z0-9-]{0,12}$/.test(row.zoning) &&
      !['NONE', 'UNKNOWN', 'TBD', 'NA'].includes(row.zoning)
    )
      property.zoning = row.zoning
    if (row.type.startsWith('Residential ')) property.property_usage_type = 'Residential'
    if (row.type.startsWith('Commercial ')) property.property_usage_type = 'Commercial'
    await emit('property', property)
    await link('property_has_property_improvement', 'property', permit)
  }
  // This PDF clips long contractor and email fields. Require an explicit business
  // indicator, and never substitute the applicant or the owner column.
  const name = row.contractor
  if (
    !row.owner &&
    /\b(?:LLC|INC|CO|CORP|BUILDERS|POOLS|HOMES|EXTERIORS|POOLS & SPAS|CONSTRUCTION|DESIGN BUILD|HOME SERVICES|POOLS SERVICES)\.?$/i.test(
      name,
    )
  ) {
    await emit('company', { name, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', permit, 'company')
    const digits = row.phone.replace(/[-() .]/g, '')
    const phone_number = /^[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? '+1' + digits : null
    const email_address = /^[A-Z0-9._+-]+@[A-Z0-9.-]+\.(?:COM|ORG|NET|EDU|GOV)$/i.test(row.email)
      ? row.email
      : null
    if (phone_number || email_address) {
      await emit('communication', { phone_number, email_address })
      await link('company_has_communication', 'company', 'communication')
    }
  }
  await emit('file', {
    name: 'Peachtree City monthly permit report ' + day.slice(0, 7),
    original_url: capture.request.url,
    file_format: 'pdf',
    document_type: 'BuildingPermit',
  })
  await link('property_improvement_has_file', permit, 'file')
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
