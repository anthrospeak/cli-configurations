// QuickJS has no ZIP or zlib module. Decode only the county's small weekly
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
    throw Error('Expected weekly XLSX report')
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
        size > 3000000 ||
        u32(h) !== 0x04034b50 ||
        u16(p + 8) & 1 ||
        ![0, 8].includes(method)
      )
        throw Error('Unsupported weekly XLSX member')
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
  if (!/^\d{4}-\d\d-\d\d$/.test(value) || new Date(value).toISOString().slice(0, 10) !== value)
    throw invalidSourceRecord;
  return value
}
function permits(bytes) {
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
      // O-Q are the job site. E-G and J-L belong to applicant and owner.
      const headers = {
        A: 'Issue Date',
        B: 'Permit Number',
        M: 'Development Type',
        N: 'Detail Description',
        O: 'Property Address',
        P: 'City',
        Q: 'Zip',
      }
      if (Object.keys(headers).some((k) => r[k] !== headers[k]))
        throw Error('Permit columns changed')
      continue
    }
    if (!Object.keys(r).length) continue
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(r.A)
    if (!m || !/^SP-\d+-\d{2}$/.test(r.B) || numbers.has(r.B))
      throw Error('Invalid or duplicate structure permit')
    numbers.add(r.B)
    rows.push({ permit_number: r.B, issue_date: iso(m[3] + '-' + m[1] + '-' + m[2]), fields: r })
  }
  if (!rows.length || count !== (xml.match(/<row\b/g) || []).length)
    throw invalidSourceRecord;
  return rows
}
const publisher = 'https://cms1files.revize.com/montgomerycountytx/'

function week(file) {
  const m = /^B(\d{1,2})-(\d{1,2})TO(\d{1,2})-(\d{1,2})\.xlsx\?t=(20\d\d)\d{8,14}$/i.exec(file)
  if (!m) throw Error('Unrecognized weekly structure report')
  const start = m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  const end = m[3].padStart(2, '0') + '-' + m[4].padStart(2, '0')
  const published = file.split('?t=')[1]
  const month = published.slice(4, 6)
  const year = Number(m[5]) - (end.slice(0, 2) > month ? 1 : 0)
  return {
    file,
    first: iso(year - (start > end ? 1 : 0) + '-' + start),
    last: iso(year + '-' + end),
  }
}
function checkSheet(report, bytes) {
  const rows = permits(bytes)
  if (rows.some((x) => x.issue_date < report.first || x.issue_date > report.last))
    throw invalidSourceRecord;
  return rows
}
const suffixes = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  COVE: 'Cv',
  CROSSING: 'Xing',
  DRIVE: 'Dr',
  GROVE: 'Grv',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  LAKES: 'Lks',
  LOOP: 'Loop',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  RUN: 'Run',
  STREET: 'St',
  TERRACE: 'Ter',
  TRACE: 'Trce',
  TRAIL: 'Trl',
  VALLEY: 'Vly',
  WAY: 'Way',
}
function clean(v) {
  return String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
}
const directions = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
}
function direction(word) {
  return directions[word] || (/^(?:[NS][EW]?|[EW])$/.test(word) ? word : null)
}
function propertyAddress(row) {
  const street = clean(row.O),
    city = clean(row.P),
    zip = clean(row.Q)
  const postal = /^(\d{5})(?:-(\d{4}))?$/.exec(zip)
  const line =
    /^([1-9]\d*(?:-?[A-Z])?) ([A-Z0-9 .'-]+?)(?:,? ((?:#|APT |STE |UNIT ?)\s*[A-Z0-9-]+))?$/.exec(
      street,
    )
  if (
    !line ||
    !postal ||
    /^(?:00000|99999)/.test(zip) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    /\b(?:UNKNOWN|UNNAMED|NO NAME|NOT AVAILABLE|NOT APPLICABLE|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|NO ADDRESS|NO SITUS|UNADDRESSED|PLACEHOLDER|VACANT|NA|NOT ASSIGNED)\b/.test(
      street + ' ' + city,
    ) ||
    /\b(?:APT|STE|UNIT|PMB|LOT|BLDG|SUITE|P\.?O\.? BOX)\b/.test(line[2])
  )
    throw invalidSourceRecord;
  const unit = line[3] || null
  const hints = Array.from(
    clean(row.N).matchAll(/(?:#|\b(?:APT|UNIT|STE|SUITE)\s*#?)\s*([A-Z0-9-]+)/g),
    (x) => x[1],
  )
  if (hints.some((x) => x !== unit?.replace(/^(?:#|APT|UNIT|STE)\s*/, '')))
    throw invalidSourceRecord;
  const words = line[2].split(' ')
  const post =
    words.length > 1 && direction(words[words.length - 1]) ? direction(words.pop()) : null
  const last = words[words.length - 1]
  const suffix = suffixes[last] || Object.values(suffixes).find((s) => s.toUpperCase() === last)
  if (suffix) words.pop()
  const pre = words.length > 1 && direction(words[0]) ? direction(words.shift()) : null
  const route =
    words.length === 2 &&
    ['INTERSTATE', 'FM', 'SH', 'US'].includes(words[0]) &&
    /^\d+$/.test(words[1])
      ? words.pop()
      : null
  // Some platted streets have no suffix. Keep the complete published name.
  const name = words.join(' ')
  if (!/[A-Z]/.test(name) || /\b(?:[NS][EW]?|[EW])\b|\d+$/.test(name))
    throw Error('Ambiguous permit street name')
  return {
    country_code: 'US',
    state_code: 'TX',
    county_name: 'Montgomery',
    street_number: line[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: city,
    postal_code: postal[1],
    plus_four_postal_code: postal[2] || null,
    route_number: route,
  }
}
function improvement(row) {
  const type = clean(row.fields.M),
    detail = clean(row.fields.N)
  let kind = {
    'SINGLE FAMILY HOUSE': 'ResidentialConstruction',
    'MANUFACTURED HOME': 'MobileHomeRV',
    COMMERCIAL: 'CommercialConstruction',
    'COMMERCIAL/RESIDENTIAL': 'GeneralBuilding',
    OTHER: 'GeneralBuilding',
  }[type]
  if (!kind) throw Error('Unsupported structure type')
  if (/^RENTAL MOBILE\b/.test(detail)) kind = 'MobileHomeRV'
  if (/^(?:RENTAL|MODEL) HOME$/.test(detail)) kind = 'ResidentialConstruction'
  if (detail === 'ADDITION') kind = 'BuildingAddition'
  return {
    permit_number: row.permit_number,
    permit_issue_date: row.issue_date,
    improvement_status: 'Permitted',
    improvement_type: kind,
    ...(kind === 'BuildingAddition' && { improvement_action: 'Addition' }),
    completion_date: null,
    contractor_type: null,
  }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  if (caps.length !== 1) throw Error('Expected one permit workbook')
  const { name, request } = caps[0]
  const key = /^(sp-\d+-\d{2})-(\d{4}-\d\d-\d\d)$/.exec(name)
  const query = request.multiValueQueryString
  if (
    !key ||
    request.method !== 'GET' ||
    !request.url.startsWith(publisher) ||
    !query ||
    Object.keys(query).length !== 1 ||
    query.t?.length !== 1
  )
    throw Error('Invalid report request')
  const file = request.url.slice(publisher.length) + '?t=' + query.t[0]
  const rows = checkSheet(week(file), await readCaptureBytes(name))
  const match = rows.find((x) => x.permit_number === key[1].toUpperCase())
  if (!match || match.issue_date !== key[2]) throw Error('Missing or conflicting permit in report')
  const doc = input.capture_documents?.[name]
  if (!doc) throw Error('Use --embed-captures')
  const link = (type, from, to) =>
    writeRelationship({ name: 'relationship_' + type, type, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await writeJson('property_improvement', improvement(match))
  await writeJson('normalized_address', propertyAddress(match.fields))
  await writeJson('file', { name: file.split('?')[0], original_url: publisher + file })
  for (const type of ['file', 'normalized_address', 'property_improvement'])
    await link(type + '_has_source_http_request', type, 'source_http_request')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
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
