// QuickJS has no ZIP or zlib module. Decode only the town's published
// XLSX members and verify their lengths and CRCs before reading any cells.
function inflate(data, size) {
  const output = new Uint8Array(size)
  let pos = 0,
    offset = 0
  function bits(n) {
    if (pos + n > data.length * 8) throw Error('Short DEFLATE stream')
    let value = 0
    for (let i = 0; i < n; i++, pos++)
      value |= ((data[pos >> 3] >> (pos & 7)) & 1) << i
    return value
  }
  function tree(lengths) {
    const tables = Array.from({ length: 16 }, () => [])
    let code = 0
    for (let n = 1; n <= 15; n++) {
      code *= 2
      for (let i = 0; i < lengths.length; i++)
        if (lengths[i] === n) tables[n][code++] = i
      if (code > 1 << n) throw Error('Invalid Huffman tree')
    }
    return () => {
      let k = 0
      for (let n = 1; n <= 15; n++) {
        k = 2 * k + bits(1)
        if (tables[n][k] !== undefined) return tables[n][k]
      }
      throw Error('Unknown Huffman code')
    }
  }
  function put(byte) {
    if (offset >= size) throw Error('Oversized worksheet')
    output[offset++] = byte
  }
  let last
  do {
    last = bits(1)
    const kind = bits(2)
    if (kind === 3) throw Error('Reserved DEFLATE block')
    if (kind === 0) {
      pos = (pos + 7) & ~7
      const n = bits(16)
      if (bits(16) !== (n ^ 65535)) throw Error('Corrupt block length')
      for (let i = 0; i < n; i++) put(bits(8))
      continue
    }
    let lit, dist
    if (kind === 1) {
      lit = tree(
        Array.from({ length: 288 }, (_, i) =>
          i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8,
        ),
      )
      dist = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const codes = Array(19).fill(0)
      const order = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
      ]
      for (let i = 0; i < nc; i++) codes[order[i]] = bits(3)
      const next = tree(codes),
        lengths = []
      while (lengths.length < nl + nd) {
        const x = next()
        if (x < 16) lengths.push(x)
        else {
          if (x === 16 && !lengths.length) throw Error('Missing repeat length')
          const n =
            x === 16 ? 3 + bits(2) : x === 17 ? 3 + bits(3) : 11 + bits(7)
          lengths.push(
            ...Array(n).fill(x === 16 ? lengths[lengths.length - 1] : 0),
          )
        }
      }
      if (lengths.length !== nl + nd || !lengths[256])
        throw Error('Invalid literal table')
      lit = tree(lengths.slice(0, nl))
      dist = tree(lengths.slice(nl))
    }
    for (;;) {
      const l = lit()
      if (l < 256) {
        put(l)
        continue
      }
      if (l === 256) break
      const dBits = Math.max(0, ((l - 257) >> 2) - 1)
      const length =
        l === 285
          ? 258
          : l <= 264
            ? l - 254
            : 3 + ((4 + ((l - 257) & 3)) << dBits) + bits(dBits)
      const d = dist(),
        extra = (d >> 1) - 1
      if (d > 29 || l > 285) throw Error('Invalid DEFLATE symbol')
      const distance =
        d < 4 ? 1 + d : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      if (distance > offset) throw Error('Invalid worksheet back-reference')
      for (let n = 0; n < length; n++) put(output[offset - distance])
    }
  } while (!last)
  if (offset !== size || Math.ceil(pos / 8) !== data.length)
    throw Error('Incorrect worksheet length')
  return output
}

function worksheetFiles(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const u16 = (i) => view.getUint16(i, true),
    u32 = (i) => view.getUint32(i, true)
  const end = bytes.length - 22,
    files = new Map()
  if (end < 0 || u32(end) !== 0x06054b50 || u16(end + 10) > 80)
    throw Error('Expected permit XLSX report')
  let p = u32(end + 16)
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(p) !== 0x02014b50) throw Error('Bad ZIP entry')
    const len = u16(p + 28),
      name = Buffer.from(bytes.subarray(p + 46, p + 46 + len)).toString()
    if (
      /^xl\/worksheets\/sheet\d+\.xml$/.test(name) &&
      name !== 'xl/worksheets/sheet1.xml'
    )
      throw Error('Multiple worksheets')
    if (
      name === 'xl/sharedStrings.xml' ||
      name === 'xl/worksheets/sheet1.xml'
    ) {
      const h = u32(p + 42),
        size = u32(p + 24),
        method = u16(p + 10)
      if (
        files.has(name) ||
        size > 5000000 ||
        u32(h) !== 0x04034b50 ||
        u16(p + 8) & 1 ||
        ![0, 8].includes(method)
      )
        throw Error('Unsupported permit XLSX member')
      const start = h + 30 + u16(h + 26) + u16(h + 28)
      const data = bytes.subarray(start, start + u32(p + 20))
      const raw = method === 8 ? inflate(data, size) : data
      let crc = -1
      for (const byte of raw) {
        crc ^= byte
        for (let bit = 0; bit < 8; bit++)
          crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
      }
      if (raw.length !== size || ~crc >>> 0 !== u32(p + 16))
        throw Error('Corrupt workbook XML')
      files.set(name, Buffer.from(raw).toString())
    }
    p += 46 + len + u16(p + 30) + u16(p + 32)
  }
  if (files.size !== 2) throw Error('Missing workbook data')
  return files
}

function iso(value) {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw invalidSourceRecord;
  return value
}
function permits(bytes) {
  const files = worksheetFiles(bytes)
  const strings = []
  for (const [, node] of files
    .get('xl/sharedStrings.xml')
    .matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const text = Array.from(
      node.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g),
      (m) => m[1],
    ).join('')
    strings.push(
      text
        .replace(
          /&(amp|lt|gt|quot|apos);/g,
          (_, entity) =>
            ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity],
        )
        .trim(),
    )
  }
  const xml = files.get('xl/worksheets/sheet1.xml')
  const rows = [],
    numbers = new Set()
  let count = 0
  for (const [, cells] of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const r = {}
    count++
    for (const [, col, n, attrs, inner] of cells.matchAll(
      /<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      if (!inner) continue
      const v = inner.match(/^<v>([^<]*)<\/v>$/)
      if (!v || +n !== count || col in r) throw Error('Unexpected permit cell')
      r[col] = attrs.includes('t="s"') ? strings[+v[1]] : v[1]
    }
    if (count === 1) {
      const header = [
        'Application Description',
        'Issue Date',
        'Permit#',
        'Project',
        'Construction',
        'Use',
        'Total Area',
        'Parcel Number',
        'Zoning',
        'Subdivision',
        'Address',
        'Contractor',
      ]
      if (header.some((v, i) => r[String.fromCharCode(65 + i)] !== v))
        throw Error('Summerville permit header changed')
      continue
    }
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(r.B)
    if (!m || !permitNumber.test(r.C) || numbers.has(r.C))
      throw Error('Invalid or duplicate permit record')
    numbers.add(r.C)
    // Summerville also issues permits in Berkeley and Charleston. The town
    // sometimes zero-pads those IDs to 13 digits too. Restrict to Dorchester
    // tax-map sheets in Summerville, including the three-digit subparcel.
    const tms =
      /^(129|130|13[5-8]|14[3-6]|15[2-4]|16[0-2]|180)(\d{2})(\d{2})(\d{3})(\d{3})$/.exec(
        r.H,
      )
    if (!tms || !Object.hasOwn(types, r.D)) continue
    const parcel_id = tms.slice(1, 5).join('-') + '.' + tms[5]
    rows.push({
      permit_number: r.C,
      issue_date: iso(m[3] + '-' + m[1] + '-' + m[2]),
      parcel_id,
      fields: r,
    })
  }
  if (!rows.length || count !== (xml.match(/<row\b/g) || []).length)
    throw invalidSourceRecord;
  return rows
}
const permitNumber = /^[A-Z]+\d{2}-\d{6}$/
const types = {
  'Residential Building Permit': 'ResidentialConstruction',
  'Commercial Building Permit': 'CommercialConstruction',
  'Mechanical Permit': 'MechanicalHVAC',
  'Electrical Permit': 'Electrical',
  'Gas Permit': 'GasInstallation',
  'Plumbing Permit': 'Plumbing',
  'Fire Permit': 'FireProtectionSystem',
  'Swimming Pool Permit': 'PoolSpaInstallation',
  'Demolition Permit': 'Demolition',
  'Encroachment Permit': 'RightOfWayPermit',
  'Mobile Home Permit': 'MobileHomeRV',
}
const origin = 'https://www.summervillesc.gov'
const path = '/DocumentCenter/View/5460'
function range(url, first, last) {
  const m = /^\/Permit-list-Through-([A-Za-z]+)-(20\d{2})$/i.exec(
    url.slice((origin + path).length),
  )
  const month =
    m &&
    'january february march april may june july august september october november december'
      .split(' ')
      .indexOf(m[1].toLowerCase()) + 1
  if (
    !url.startsWith(origin + path) ||
    !month ||
    first > last ||
    first < m[2] + '-01-01' ||
    last > new Date(Date.UTC(+m[2], month, 0)).toISOString().slice(0, 10)
  )
    throw invalidSourceRecord;
}
function select(rows, id, day) {
  const row = rows.find((r) => r.permit_number === id)
  if (!row || row.issue_date !== day)
    throw invalidSourceRecord;
  return row
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /\b(?:NA|NONE|NULL|UNKNOWN|UNK|TBD|TBA|UNASSIGNED|UNAVAILABLE|NOT AVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|VACANT|UNNAMED|MULTIPLE|VARIOUS|PO BOX|LOT|TRACT)\b/
const suffixes =
  'Rd St Ave Blvd Cir Dr Pkwy Ln Way Pl Ter Ct Pt Trl Loop Trce Run Path Aly Cv Xing Sq Ext Hts Rdg Bnd Row Grv Mnr Crk Gln Walk Pike Park Hwy'.split(
    ' ',
  )
function street(raw) {
  const line = clean(raw).replace(/\.(?= |$)/g, '')
  const m =
    /^([1-9]\d{0,6}[A-Z]?) (.+?)(?:,? (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (!m || missing.test(line) || /^(?:0+|NA|NONE|UNK)$/.test(m[3]))
    throw Error('Missing or placeholder situs')
  const parts = m[2].split(' ')
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const pre =
    parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const name = parts.join(' ')
  const highway = /^(?:(?:SC|US) )?HWY \d+[A-Z]?$/.test(name)
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:AND|OR|APT|UNIT|STE|SUITE|BOX)\b/.test(name) ||
    (!highway && (!suffix || /\b\d+[A-Z]?\b/.test(name)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Dorchester',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix ?? null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] ?? null,
    route_number: null,
  }
}
function improvement({ fields: r, permit_number, issue_date }) {
  const details = clean(r.A)
  let kind = types[r.D]
  let action = {
    'New Construction': 'New',
    Repair: 'Repair',
    Addition: 'Addition',
    Alteration: 'Alteration',
    'Tenant Upfit': 'Alteration',
    'Alteration/Re-Development': 'Alteration',
  }[r.E]
  if (r.E === 'Roof') kind = 'Roofing'
  if (r.E === 'Solar Panels') kind = 'Solar'
  if (r.E === 'Addition') kind = 'BuildingAddition'
  if (kind === 'Demolition') action = 'Remove'
  if (!action) {
    if (/\b(?:REPLACE|REPLACEMENT|CHANGE ?OUT|RE-?ROOF)\b/.test(details))
      action = 'Replacement'
    else if (/^(?:NEW |NEW$)/.test(details)) action = 'New'
    else if (/^ADD (?:A |AN )?/.test(details)) action = 'Addition'
    else if (/^REPAIR\b/.test(details)) action = 'Repair'
  }
  const result = {
    permit_number,
    permit_issue_date: issue_date,
    improvement_type: kind,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  if (action) result.improvement_action = action
  if (/^OWNER(?: BUILDER)?$/.test(clean(r.L))) {
    result.is_owner_builder = true
    result.contractor_type = 'DIY'
  }
  return result
}
async function mapPreparedRecord({
  input,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const { name, request } = caps[0]
  const key = /^([a-z]+\d{2}-\d{6})-(\d{4}-\d\d-\d\d)$/.exec(name)
  if (
    caps.length !== 1 ||
    !key ||
    request.method !== 'GET' ||
    Object.keys(request.multiValueQueryString ?? {}).length
  )
    throw Error('Expected one town report')
  range(request.url, iso(key[2]), key[2])
  const row = select(
    permits(await readCaptureBytes(name)),
    key[1].toUpperCase(),
    key[2],
  )
  const fields = row.fields
  const address = street(fields.K)
  for (const m of clean(fields.A).matchAll(
    /\b(?:APT|APARTMENT|UNIT|STE|SUITE) +#?([A-Z]?\d+[A-Z-]*|[A-Z])\b/g,
  )) {
    if (m[1] !== address.unit_identifier)
      throw invalidSourceRecord;
  }
  const prop = {
    parcel_identifier: row.parcel_id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (fields.I && !missing.test(clean(fields.I))) prop.zoning = clean(fields.I)
  if (fields.J && !missing.test(clean(fields.J)))
    prop.subdivision = clean(fields.J)
  if (fields.E === 'Residential' || /^R-\d Residential/.test(fields.F))
    prop.property_usage_type = 'Residential'
  if (fields.E === 'Commercial' || fields.D === 'Commercial Building Permit')
    prop.property_usage_type = 'Commercial'
  if (
    fields.D === 'Residential Building Permit' &&
    fields.E === 'New Construction' &&
    /\bTOWN ?HOME\b/i.test(fields.A)
  )
    prop.structure_form = 'TownhouseRowhouse'
  const contractor = clean(fields.L)
  const company =
    /\b(?:LLC|INC|CORP|LTD|LP|COMPANY|ELECTRIC|SERVICES|CONSTRUCTION|PLUMBING|ROOFING|MECHANICAL|BUILDERS|SOLUTIONS|HEATING|COOLING|HVAC)\b/.test(
      contractor,
    ) && !missing.test(contractor)
  const permit = improvement(row)
  let seq = 0
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + ++seq, type, from, to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[name],
  )
  await emit('property', prop)
  await emit('parcel', { parcel_identifier: row.parcel_id })
  await emit('normalized_address', address)
  await emit('property_improvement', permit)
  await emit('file', {
    name: 'Summerville issued permits',
    original_url: request.url,
  })
  await link(
    'property_has_property_improvement',
    'property',
    'property_improvement',
  )
  await link(
    'parcel_has_property_improvement',
    'parcel',
    'property_improvement',
  )
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (company) {
    await emit('company', { name: contractor, sunbiz_document_number: null })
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
