const clean = (v) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const missing =
  /\b(?:ADDRESS|UNASSIGNED|UNNAMED|UNK|UNKNOWN|UNAVAILABLE|UNDEFINED|UNDETERMINED|NO NAME|NO SITUS|NO STREET|PENDING|NOT ASSIGNED|NOT AVAILABLE|MULTIPLE|VARIOUS|VACANT|NONE|NULL|REDACTED|SUPPRESSED|TBD|TBA|TEST|N\/?A|P ?O BOX|X+)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes =
  'Aly Ave Bch Blvd Brk Cir Cmn Ct Cv Dr Ext Grn Hbr Hl Hts Hwy Ln Loop Mall Mdw Mews Park Path Pkwy Pl Plz Pt Rd Rdg Row Run Sq St Ter Tpke Trl Walk Way Xing'.split(
    ' ',
  )
function site(line, municipality, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9' -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    missing.test(line) ||
    /^9{4,}$/.test(m[1]) ||
    (m[3] && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(m[3]))
  )
    throw Error('Invalid situs or unit')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const last = parts.pop()
  const suffix =
    {
      ROAD: 'Rd',
      AVENUE: 'Ave',
      DRIVE: 'Dr',
      STREET: 'St',
      LANE: 'Ln',
      TERRACE: 'Ter',
      CIRCLE: 'Cir',
      COURT: 'Ct',
      BOULEVARD: 'Blvd',
      PLACE: 'Pl',
      TRAIL: 'Trl',
      HILL: 'Hl',
      HIGHWAY: 'Hwy',
      PARKWAY: 'Pkwy',
    }[last] || suffixes.find((s) => s.toUpperCase() === last)
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (
    !suffix ||
    !/[A-Z]/.test(parts.join('')) ||
    parts.some(
      (x) =>
        direction.test(x) || /^(UNIT|APT|STE|SUITE|BLDG|LOT|FL|RM)$/.test(x),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: city,
    municipality_name: municipality,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'CT',
    country_code: 'US',
    county_name: 'Western Connecticut Planning Region',
  }
}
function day(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: 0:00| 12:00:00 AM)?$/.exec(value)
  if (!m) throw Error('Unsupported transfer date')
  const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (
    date <= '1900-01-01' ||
    date === '1970-01-01' ||
    date > '2099-12-31' ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw invalidSourceRecord;
  return date
}
// Bounded zlib decoder for M5 forms with one dynamic Huffman block.
function inflate(bytes) {
  const fail = () => {
    throw Error('Unsupported or corrupt M5 form')
  }
  if (bytes[0] !== 120 || bytes[1] !== 156) fail()
  let bit = 16
  function get(n) {
    let value = 0
    if (bit + n > bytes.length * 8) fail()
    for (let i = 0; i < n; i++, bit++)
      value |= ((bytes[bit >> 3] >> (bit & 7)) & 1) << i
    return value
  }
  function tree(lengths) {
    const codes = []
    let next = 0
    for (let n = 1; n <= 15; n++) {
      next *= 2
      const row = (codes[n] = new Map())
      lengths.forEach((len, i) => {
        if (len === n) row.set(next++, i)
      })
      if (next > 2 ** n) fail()
    }
    return () => {
      let code = 0
      for (let n = 1; n <= 15; n++) {
        code = code * 2 + get(1)
        if (codes[n].has(code)) return codes[n].get(code)
      }
      fail()
    }
  }
  if (get(1) !== 1 || get(2) !== 2) fail()
  const nl = 257 + get(5),
    nd = 1 + get(5),
    nc = 4 + get(4),
    sizes = []
  const order = [
    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
  ]
  for (let i = 0; i < nc; i++) sizes[order[i]] = get(3)
  const code = tree(sizes),
    lengths = []
  while (lengths.length < nl + nd) {
    const c = code()
    if (c < 16) lengths.push(c)
    else {
      if (c === 16 && !lengths.length) fail()
      const n = c === 16 ? 3 + get(2) : c === 17 ? 3 + get(3) : 11 + get(7)
      lengths.push(...Array(n).fill(c === 16 ? lengths.at(-1) : 0))
    }
  }
  if (lengths.length !== nl + nd || !lengths[256]) fail()
  const lit = tree(lengths.slice(0, nl)),
    dist = tree(lengths.slice(nl))
  const base = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67,
    83, 99, 115, 131, 163, 195, 227, 258,
  ]
  const out = []
  for (;;) {
    if (out.length > 131072) fail()
    const x = lit()
    if (x === 256) break
    if (x < 256) {
      out.push(x)
      continue
    }
    if (x > 285) fail()
    const i = x - 257,
      len = base[i] + get(i === 28 ? 0 : Math.max(0, (i >> 2) - 1))
    const d = dist(),
      e = (d >> 1) - 1
    const offset = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << e) + get(e)
    if (d >= 30 || offset > out.length) fail()
    for (let j = 0; j < len; j++) out.push(out[out.length - offset])
  }
  let a = 1,
    b = 0
  for (const c of out) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  const end = Math.ceil(bit / 8)
  if (
    bytes[end] !== b >> 8 ||
    bytes[end + 1] !== (b & 255) ||
    bytes[end + 2] !== a >> 8 ||
    bytes[end + 3] !== (a & 255)
  )
    fail()
  if (end + 4 !== bytes.length) fail()
  return out.map((c) => String.fromCharCode(c)).join('')
}
// Bethel Building Department M5 monthly issued-permit reports. These
// contain digitally printed cells in compressed PDF form XObjects.
const host = 'https://bethel-ct.gov'
const prefix =
  host + '/vertical/sites/%7B90B1B948-C443-4CA6-8B88-90B1EEA9B1E2%7D/uploads/'
const months =
  'January February March April May June July August September October November December'.split(
    ' ',
  )
function iso(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}
function reportMonth(url) {
  const m =
    /^([A-Za-z]+)_(20\d\d)_(?:Monthly_)?Permits?(?:_Issued|_Report)(?:\(\d+\))?\.pdf$/i.exec(
      url.slice(prefix.length),
    )
  if (!url.startsWith(prefix) || !m || !months.includes(m[1]))
    throw Error('Unrecognized report link')
  return m[2] + '-' + String(months.indexOf(m[1]) + 1).padStart(2, '0')
}
function records(bytes, url) {
  const month = reportMonth(url)
  if (bytes.length > 3000000) throw Error('Report too large')
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  if (!pdf.startsWith('%PDF-1.') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Missing PDF')
  const pages = Number(pdf.match(/\/Count\s+(\d+)\s*\/Kids/)?.[1])
  const rows = [],
    seen = new Set()
  let titles = 0,
    bodies = 0,
    header,
    printed
  // PDFium repeats the first page form as the clipped header on later
  // pages. Read each distinct body once, including continuations.
  const forms =
    /(\d+) 0 obj\s*<<\s*\/BBox\s*\[\s*0 0 684 [\d.]+\]\s*\/Filter\s*\/FlateDecode\s*\/Length (\d+)[\s\S]{0,550}?>>\s*stream\r?\n/g
  for (const m of pdf.matchAll(forms)) {
    const start = m.index + m[0].length,
      end = start + Number(m[2])
    if (!/^\r?\nendstream/.test(pdf.slice(end, end + 15)))
      throw Error('Bad form size')
    const stream = inflate(bytes.subarray(start, end))
    const cells = []
    for (const t of stream.matchAll(
      /1 0 0 -1 ([\d.]+) ([\d.]+) Tm\r?\n\[(.*?)\] TJ/g,
    )) {
      const value = Array.from(
        t[3].matchAll(/\(((?:\\.|[^()])*)\)/g),
        (s) => s[1],
      )
        .join('')
        .replace(/\\([()\\])/g, '$1')
        .replace(/\\240/g, ' ')
        .trim()
      cells.push({ x: +t[1], y: +t[2], value })
    }
    if (cells.length !== stream.split(' TJ').length - 1 || !cells.length)
      throw Error('Unsupported M5 text encoding')
    if (cells[0].value === 'M5 Permit Report') {
      const range = /^From (\S+) To (\S+)$/.exec(cells[1].value)
      const last = new Date(month + '-01')
      last.setUTCMonth(last.getUTCMonth() + 1, 0)
      if (
        !range ||
        day(range[1]) !== month + '-01' ||
        day(range[2]) < last.toISOString().slice(0, 10)
      )
        throw Error('Wrong report period')
      titles++
      continue
    }
    if (seen.has(stream)) continue
    seen.add(stream)
    bodies++
    if (/^Count by /.test(cells[0].value) && printed) continue
    if (!header) {
      header = cells.splice(0, 38)
      if (
        header.map((c) => c.value).join(' ') !==
        'Application Date Permit Date Permit Number Permit Close Date Permit Type Parcel Owner Legal Address Work PrintKey Work SWIS / Unique id Property Class Company Contractor Contractor Addr. Contractor Phone Work Description Square Footage Cost of Construction Fee Total Parcel Zone Flood Zone Flags'
      )
        throw invalidSourceRecord;
    }
    for (const c of cells) {
      if (c.x === 6) {
        if (printed) throw Error('Unexpected record after totals')
        rows.push([])
      }
      if (!rows.length) throw invalidSourceRecord;
      rows.at(-1).push(c)
      if (c.x === 6 && c.value === 'Total:') printed = true
    }
  }
  const total = rows.pop()
  if (
    !pages ||
    titles !== pages ||
    bodies !== pages ||
    !printed ||
    total[1]?.value !== String(rows.length)
  )
    throw invalidSourceRecord;
  const shift = header[14].x - 461
  if (
    Math.abs(shift) > 25 ||
    Math.abs(header[11].x - shift - 411) > 1 ||
    Math.abs(header[32].x - shift - 1092) > 2
  )
    throw Error('Unsupported M5 column positions')
  const all = rows
    .map((cells) => {
      const get = (x, delta = 0) =>
        cells
          .filter((c) => Math.abs(c.x - x - delta) < 1.5)
          .map((c) => c.value)
          .join(' ')
          .trim()
      const request_identifier = get(116.56),
        issued = day(get(66.79))
      if (
        !/^(?:B|M|PZ)-\d\d-\d{4}$/.test(request_identifier) ||
        cells[1].y !== cells[2].y
      )
        throw Error('Invalid permit row')
      return {
        request_identifier,
        issued,
        applied: get(6),
        closed: get(173.35),
        kind: get(223.16),
        street: get(391.69, shift),
        parcel: get(460.98, shift),
        company: get(593.64, shift),
        work: get(885.74, shift),
        fee: get(1091.01, shift),
      }
    })
    .filter(
      (r) =>
        !r.request_identifier.startsWith('PZ-') && r.issued.startsWith(month),
    )
  if (new Set(all.map((r) => r.request_identifier)).size !== all.length)
    throw Error('Ambiguous building permit')
  return all
}
async function mapPreparedRecord({
  input,
  readCaptureBytes,
  writeRelationship,
  writeJson,
}) {
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  async function source(c) {
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[c.name],
    )
    return key
  }
  async function emit(type, obj, relation = type, key = type, src = primary) {
    await writeJson(key, obj)
    await link(type + '_has_source_http_request', key, src)
    if (relation) await link('property_has_' + relation, 'property', key)
    return key
  }

  const [c, ...extra] = input.captures.captures
  const req = c?.request,
    id = input.captures.request_identifier
  if (
    extra.length ||
    c?.name !== 'issued' ||
    c.path !== 'captures/issued.pdf' ||
    c.type !== 'pdf' ||
    req?.method !== 'GET' ||
    Object.keys(req).length !== 2 ||
    typeof id !== 'string' ||
    !/^[BM]-\d\d-\d{4}$/.test(id)
  )
    throw invalidSourceRecord;
  if (input.captures.sourceUrl !== req.url)
    throw invalidSourceRecord;
  const r = records(readCaptureBytes('issued'), req.url).find(
    (v) => v.request_identifier === id,
  )
  if (!r || !/^\d+ \d+ [A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(r.parcel))
    throw invalidSourceRecord;
  const applied = day(r.applied),
    closed = r.closed ? day(r.closed) : null
  if (applied > r.issued || (closed && closed < r.issued))
    throw Error('Conflicting permit dates')
  const address = site(clean(r.street), 'BETHEL', null, null)
  if (
    /\b(?:SUITE|APT|UNIT)\s*#?\s*\d+[A-Z]?\s*(?:-|:|$)|\b(?:SUITE|APT|UNIT)\s*#\s*\w+|\bSUITE [A-Z]\b/i.test(
      r.work,
    )
  )
    throw invalidSourceRecord;
  const kinds = {
    'ALTERATIONS- RESIDENTIAL': 'ResidentialConstruction',
    'ALTERATIONS- COMMERCIAL': 'CommercialConstruction',
    'NEW COMMERCIAL': 'CommercialConstruction',
    'TWO FAMILY': 'ResidentialConstruction',
    ELECTRICAL: 'Electrical',
    HVAC: 'MechanicalHVAC',
    PLUMBING: 'Plumbing',
    'SOLAR SYSTEMS': 'Solar',
    'GARAGE - CARPORT - SHED': 'GeneralBuilding',
    'COMMERCIAL HOOD': 'MechanicalHVAC',
    GENERATOR: 'Electrical',
    DECK: 'GeneralBuilding',
  }
  const work = clean(r.work)
  const improvement = {
    permit_number: id,
    permit_issue_date: r.issued,
    application_received_date: applied,
    improvement_status: closed ? null : 'Permitted',
    completion_date: null,
    contractor_type: null,
    improvement_type: kinds[r.kind] || null,
  }
  if (closed) improvement.permit_close_date = closed
  if (r.fee) {
    if (!/^\$(?:0|[1-9]\d{0,2}(?:,\d{3})*)\.\d\d$/.test(r.fee))
      throw Error('Invalid Fee Total')
    improvement.fee = Number(r.fee.slice(1).replace(/,/g, ''))
  }
  if (/\bREPLAC(?:E|EMENT|ING)\b/.test(work))
    improvement.improvement_action = 'Replacement'
  else if (/^ALTERATIONS/.test(r.kind) || /^UPGRADE\b/.test(work))
    improvement.improvement_action = 'Alteration'
  else if (/^NEW /.test(r.kind) || /^INSTALL(?:ATION)?\b/.test(work))
    improvement.improvement_action = 'New'
  else if (/^REPAIR\b/.test(work)) improvement.improvement_action = 'Repair'
  const primary = await source(c)
  await emit('property_improvement', improvement, null)
  await emit('normalized_address', address, null)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await emit('parcel', { parcel_identifier: r.parcel }, null)
  await link(
    'parcel_has_property_improvement',
    'parcel',
    'property_improvement',
  )
  await emit(
    'file',
    { name: req.url.split('/').at(-1), original_url: req.url },
    null,
  )
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (
    r.company &&
    !missing.test(clean(r.company)) &&
    !/\b(?:DBA|ATTN|C\/O)\b|[;|/]/i.test(r.company) &&
    /\b(?:LLC|INC|LTD|CORP|LLP|INCORPORATED|CORPORATION)\.?$/i.test(r.company)
  ) {
    await emit(
      'company',
      { name: r.company, sunbiz_document_number: null },
      null,
    )
    await link(
      'property_improvement_has_contractor',
      'property_improvement',
      'company',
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
