// QuickJS has no ZIP or zlib module. Decode only the county's monthly
// XLSX members and verify their lengths and CRCs before reading any cells.
function inflate(data, size) {
  const output = new Uint8Array(size)
  let pos = 0,
    offset = 0
  function bits(n) {
    if (pos + n > data.length * 8) throw Error('Short DEFLATE stream')
    let value = 0
    for (let i = 0; i < n; i++, pos++) value |= ((data[pos >> 3] >> (pos & 7)) & 1) << i
    return value
  }
  function tree(lengths) {
    const tables = Array.from({ length: 16 }, () => [])
    let code = 0
    for (let n = 1; n <= 15; n++) {
      code *= 2
      for (let i = 0; i < lengths.length; i++) if (lengths[i] === n) tables[n][code++] = i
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
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
      dist = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const codes = Array(19).fill(0)
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
      for (let i = 0; i < nc; i++) codes[order[i]] = bits(3)
      const next = tree(codes),
        lengths = []
      while (lengths.length < nl + nd) {
        const x = next()
        if (x < 16) lengths.push(x)
        else {
          if (x === 16 && !lengths.length) throw Error('Missing repeat length')
          const n = x === 16 ? 3 + bits(2) : x === 17 ? 3 + bits(3) : 11 + bits(7)
          lengths.push(...Array(n).fill(x === 16 ? lengths[lengths.length - 1] : 0))
        }
      }
      if (lengths.length !== nl + nd || !lengths[256]) throw Error('Invalid literal table')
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
        l === 285 ? 258 : l <= 264 ? l - 254 : 3 + ((4 + ((l - 257) & 3)) << dBits) + bits(dBits)
      const d = dist(),
        extra = (d >> 1) - 1
      if (d > 29 || l > 285) throw Error('Invalid DEFLATE symbol')
      const distance = d < 4 ? 1 + d : 1 + ((2 + (d & 1)) << extra) + bits(extra)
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
    throw Error('Expected monthly XLSX report')
  let p = u32(end + 16)
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(p) !== 0x02014b50) throw Error('Bad ZIP entry')
    const len = u16(p + 28),
      name = Buffer.from(bytes.subarray(p + 46, p + 46 + len)).toString()
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name) && name !== 'xl/worksheets/sheet1.xml')
      throw Error('Multiple worksheets')
    if (name === 'xl/sharedStrings.xml' || name === 'xl/worksheets/sheet1.xml') {
      const h = u32(p + 42),
        size = u32(p + 24),
        method = u16(p + 10)
      if (
        files.has(name) ||
        size > 10000000 ||
        u32(h) !== 0x04034b50 ||
        u16(p + 8) & 1 ||
        ![0, 8].includes(method)
      )
        throw Error('Unsupported monthly XLSX member')
      const start = h + 30 + u16(h + 26) + u16(h + 28)
      const data = bytes.subarray(start, start + u32(p + 20))
      const raw = method === 8 ? inflate(data, size) : data
      let crc = -1
      for (const byte of raw) {
        crc ^= byte
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
      }
      if (raw.length !== size || ~crc >>> 0 !== u32(p + 16)) throw Error('Corrupt workbook XML')
      files.set(name, Buffer.from(raw).toString())
    }
    p += 46 + len + u16(p + 30) + u16(p + 32)
  }
  if (files.size !== 2) throw Error('Missing workbook data')
  return files
}

function iso(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw invalidSourceRecord;
  return value
}
function permits(bytes, month) {
  const files = worksheetFiles(bytes)
  const strings = []
  for (const [, node] of files.get('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const text = Array.from(node.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g), (m) => m[1]).join('')
    strings.push(
      text
        .replace(
          /&(amp|lt|gt|quot|apos);/g,
          (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity],
        )
        .trim(),
    )
  }
  const xml = files.get('xl/worksheets/sheet1.xml')
  const rows = [],
    numbers = new Set()

  const header =
    'Permit Number|Declared Value|Building Type|Permit Class|Permit Type Desc|Permit Status|Site Address|Property ID|Date Issued|Date Applied|Total SF|Total Units|Const Type|Owner Name|City|State|Zip|Contractor Type|License Number|Contractor Name|City 1|State 1|Zip 1'
  let count = 0
  for (const [, index, cells] of xml.matchAll(/<row r="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (+index !== ++count) throw Error('Unexpected row sequence')
    if (!cells) continue
    const r = {}
    for (const [, col, n, attrs, inner] of cells.matchAll(
      /<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      if (!inner) continue
      const v = inner.match(/^<v>([^<]*)<\/v>$/)
      if (!v || n !== index || col in r) throw Error('Unexpected permit cell')
      r[col] = attrs.includes('t="s"') ? strings[+v[1]] : v[1]
      if (r[col] === undefined) throw Error('Bad shared string')
    }
    if (count === 2) {
      if ([...'ABCDEFGHIJKLMNOPQRSTUVW'].map((k) => r[k]).join('|') !== header)
        throw Error('Unexpected issued permit columns')
      continue
    }
    if (!Object.keys(r).length) continue
    if (count < 3 || !permitPattern.test(r.A) || !r.E) throw Error('Unexpected permit row')
    const day = excelDay(r.I)
    if (!day.startsWith(month + '-')) throw Error('Issue date outside report month')
    // Revisions reuse the original permit number. They are not new permits.
    if (/^Revision\b/i.test(r.E) || r.E === 'Certificate of Use') continue
    if (numbers.has(r.A)) throw Error('Duplicate original permit')
    numbers.add(r.A)
    rows.push({ permit_number: r.A, issue_date: day, fields: r })
  }
  if (
    !rows.length ||
    count !== (xml.match(/<row\b/g) || []).length ||
    !xml.includes('ref="A1:W' + count + '"')
  )
    throw invalidSourceRecord;
  return rows
}
function excelDay(value) {
  if (!/^\d{5}(?:\.\d+)?$/.test(value)) throw Error('Expected Excel date')
  return new Date((Math.floor(Number(value)) - 25569) * 86400000).toISOString().slice(0, 10)
}
const publisher = 'https://www.collier.gov'
const permitPattern = /^PR[A-Z]{2,3}\d{11}$/
const pathPattern =
  /^\/files\/content\/county\/v\/\d+\/business-resources\/building-permits-construction\/meetings-advisory-boards-reports\/monthly-building-permit-reports\/(\d{4})-(\d{1,2})-issued(?:-permits)?\.xlsx$/i
function fileMonth(path) {
  const parts = pathPattern.exec(path)
  return parts && parts[1] + '-' + parts[2].padStart(2, '0')
}
// Column G is the site. Columns O-Q and U-W belong to the owner and contractor.
function siteAddress(value) {
  const parts = (value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
    .split(/\s*,\s*/)
  if (parts.length !== 2 && !(parts.length === 3 && parts[1] === '(UNIT)'))
    throw invalidSourceRecord;
  const town = /^([A-Z][A-Z .'-]+?)(?: FL)?(?: ((?:341|339)\d\d)(?:-(\d{4}))?)?$/.exec(parts.at(-1))
  if (
    !town ||
    !/^(NAPLES|CITY OF NAPLES|AVE MARIA|IMMOKALEE|GOODLAND|EVERGLADES CITY|CHOKOLOSKEE|OCHOPEE|BONITA SPRINGS|MARCO ISLAND|COPELAND|VANDERBILT BEACH)$/.test(
      town[1],
    )
  )
    throw Error('Invalid or missing site city')
  let line = parts[0].replace(/\./g, '')
  if (
    /\b(UNKNOWN|UNK|UNASSIGNED|NULL|NA|NONE|PRIVATE|REDACTED|TEST|X+|EXEMPT|VACANT|TBD|TBA|NOT AVAILABLE|UNNAMED|NO NAME|NO ADDRESS|ADDRESS|P ?O BOX|PENDING|INVALID|CONFIDENTIAL|WITHHELD|PROTECTED|MISSING|MULTIPLE|NOT ASSIGNED|UNAVAILABLE|NO STREET|UNDETERMINED)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  let unit = null
  const explicit = / (?:# *|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  const marked = parts.length === 3 && / ([A-Z0-9-]*\d[A-Z0-9-]*)$/.exec(line)
  if (explicit || marked) {
    const m = explicit || marked
    unit = m[1]
    line = line.slice(0, m.index)
  }
  if ((parts.length === 3 && !unit) || /^(0+|X+|UNKNOWN|NA|NONE|TBD)$/.test(unit || ''))
    throw invalidSourceRecord;
  const street =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PARK|SQ|PLZ|ROW|VW)(?: (N|S|E|W|NE|NW|SE|SW))?$/.exec(
      line,
    )
  if (
    !street ||
    !/[A-Z]/.test(street[3]) ||
    /\b(?:UNIT|APT|SUITE|STE|LOT|BLDG|BUILDING|N|E|S|W|NE|NW|SE|SW)\b|\b(?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL|LOOP) \d/.test(
      street[3],
    )
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'FL',
    county_name: 'Collier',
    city_name: town[1],
    postal_code: town[2] || null,
    plus_four_postal_code: town[3] || null,
    street_number: street[1],
    street_pre_directional_text: street[2] || null,
    street_name: street[3],
    street_suffix_type: street[4][0] + street[4].slice(1).toLowerCase(),
    street_post_directional_text: street[5] || null,
    unit_identifier: unit,
    route_number: null,
  }
}

function improvement({ permit_number, issue_date, fields: r }) {
  const applied = r.J ? excelDay(r.J) : null
  if (applied && applied > issue_date) throw Error('Conflicting application date')
  const kinds = {
    Mechanical: 'MechanicalHVAC',
    Plumbing: 'Plumbing',
    Reroof: 'Roofing',
    Electrical: 'Electrical',
    'Doors/Windows Only': 'ExteriorOpeningsAndFinishes',
    'Garage Doors': 'ExteriorOpeningsAndFinishes',
    'Aluminum Structure': 'GeneralBuilding',
    'Carport/Shed': 'GeneralBuilding',
    Garage: 'GeneralBuilding',
    Gas: 'GasInstallation',
    Fence: 'Fencing',
    'Wall/Fence with Structural Elements': 'Fencing',
    Pool: 'PoolSpaInstallation',
    'Well Permits': 'WellPermit',
    'ROW Commercial': 'RightOfWayPermit',
    'ROW Residential': 'RightOfWayPermit',
    Demolition: 'Demolition',
    Solar: 'Solar',
    Marine: 'DockAndShore',
    'Shutters/Storm Protection/Screening Systems': 'ShutterAwning',
    'Shutters/Doors/Windows': 'ShutterAwning',
    'Mobile Home/Trailer': 'MobileHomeRV',
    Building:
      r.M === 'Addition'
        ? 'BuildingAddition'
        : r.C === '1 to 2 Family'
          ? 'ResidentialConstruction'
          : r.C === 'Commercial'
            ? 'CommercialConstruction'
            : 'GeneralBuilding',
  }
  const kind =
    kinds[r.E] ||
    (/^(?:Fire |Underground Fire |Pre-Engineered Fire )/.test(r.E) ? 'FireProtectionSystem' : null)
  if (!kind) throw Error('Unsupported permit description')
  const status = {
    Issued: 'Permitted',
    Finaled: 'Completed',
    'Finalled - Processing Refund': 'Completed',
    'Inspections Commenced': 'InProgress',
    Cancelled: 'Cancelled',
  }[r.F]
  const action = {
    'New Construction': 'New',
    'Alteration/Remodel': 'Alteration',
    Addition: 'Addition',
    Demolition: 'Remove',
  }[r.M]
  const owner = r.R === 'Owner Builder'
  return {
    permit_number,
    permit_issue_date: issue_date,
    application_received_date: applied,
    improvement_type: kind,
    improvement_action: action,
    improvement_status: status || null,
    completion_date: null,
    contractor_type: owner ? 'DIY' : null,
    is_owner_builder: owner ? true : r.R === 'Contractor' ? false : undefined,
  }
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  if (caps.length !== 1) throw Error('Expected one issued permit report')
  const { name, request } = caps[0]
  const key = /^(pr[a-z]{2,3}\d{11})-(\d{4}-\d\d-\d\d)$/.exec(name)
  if (
    !key ||
    request.method !== 'GET' ||
    !request.url.startsWith(publisher) ||
    fileMonth(request.url.slice(publisher.length)) !== iso(key[2]).slice(0, 7) ||
    Object.keys(request.multiValueQueryString || {}).length ||
    input.captures.sourceUrl !== request.url ||
    input.captures.request_identifier != null
  )
    throw invalidSourceRecord;
  const rows = permits(await readCaptureBytes(name), key[2].slice(0, 7))
  const row = rows.find((x) => x.permit_number === key[1].toUpperCase())
  if (!row || row.issue_date !== key[2]) throw invalidSourceRecord;
  const r = row.fields
  const address = siteAddress(r.G)
  const details = improvement(row)
  const doc = input.capture_documents?.[name]
  if (!doc) throw Error('Use --embed-captures')
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + type, type, from, to })
  async function emit(type, record) {
    await writeJson(type, record)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await emit('property_improvement', details)
  await emit('normalized_address', address)
  await emit('file', { name: request.url.split('/').at(-1), original_url: request.url })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // Short IDs may lack leading zeros. Never construct a different identifier.
  if (r.H && !/^(?!0+$)\d{8,11}$/.test(r.H)) throw Error('Ambiguous property identifier')
  if (r.H) {
    await emit('parcel', { parcel_identifier: r.H })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  if (
    r.R === 'Contractor' &&
    /\b(?:INC|LLC|LP|CORP|CORPORATION|LTD)\.?$/i.test(r.T) &&
    !/\b(?:DBA|UNKNOWN|CONFIDENTIAL|REDACTED)\b|\//i.test(r.T)
  ) {
    await emit('company', { name: r.T, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
    if (/^[A-Z]+[0-9]+$/.test(r.S)) {
      await emit('license', { license_identifier: r.S })
      await link('contractor_has_license', 'company', 'license')
    }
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
