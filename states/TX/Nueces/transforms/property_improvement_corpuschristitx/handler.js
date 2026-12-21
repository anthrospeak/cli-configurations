// QuickJS has no ZIP or zlib module. Decode only the city's monthly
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
        size > 3000000 ||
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
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) || new Date(value).toISOString().slice(0, 10) !== value)
    throw invalidSourceRecord;
  return value
}
function permits(bytes, month) {
  const label = labelFor(month)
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
    if (count < 3) continue
    for (const [, col, n, attrs, inner] of cells.matchAll(
      /<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      if (!inner) continue
      const v = inner.match(/^<v>([^<]*)<\/v>$/)
      if (!v || +n !== count || col in r) throw Error('Unexpected permit cell')
      r[col] = attrs.includes('t="s"') ? strings[+v[1]] : v[1]
    }
    if (count === 3 && r.H !== 'CITY OF CORPUS CHRISTI') throw Error('Unexpected publisher')
    if (count === 5 && r.H !== 'Permit Report - ' + label) throw invalidSourceRecord;
    if (count === 8) {
      const header = [...'BCDEFGHIJKLMNOPQRST'].map(c => r[c]).join('|')
      if (header !== 'Permit|Appl Type|Work Type|Sub Work|Status|Tax ID|Project|Str No|Str Name|City|Zip|Issued|Sq Ft|Value|Applicant|Fees|Units|Floors|Flood Zn')
        throw invalidSourceRecord;
    }
    if (count <= 8 || !Object.keys(r).length || /^Printed By :/.test(r.A)) continue
    if (!/^[A-Z]+\d+[A-Z0-9]*$/.test(r.B) || numbers.has(r.B) || !/^\d{5}$/.test(r.M))
      throw Error('Missing or duplicate permit or issue date')
    numbers.add(r.B)
    const date = new Date((Number(r.M) - 25569) * 86400000).toISOString().slice(0, 10)
    if (!date.startsWith(month)) throw invalidSourceRecord;
    // Exclude occupancy certificates and compliance certificates.
    if (['COO', 'COC'].includes(r.C)) continue
    rows.push({ permit_number: r.B, issue_date: date, fields: r })
  }
  if (!rows.length || count !== (xml.match(/<row\b/g) || []).length) throw invalidSourceRecord;
  return rows
}

const publisher = 'https://www.corpuschristitx.gov'
const months = 'January February March April May June July August September October November December'.split(' ')
const labelFor = month => months[Number(month.slice(5)) - 1] + ' ' + month.slice(0, 4)
const pathPattern = /^\/media\/[a-z0-9]+\/[a-z0-9-]+\.xlsx$/i

function propertyAddress(r) {
  const clean = s => (s || '').trim().replace(/\s+/g, ' ').toUpperCase()
  const city = clean(r.K)
  const number = clean(r.I)
  const postal = /^784\d{2}$/.exec(clean(r.L))
  const line = clean(r.J)
  const missing = /\b(?:UNKNOWN|UNK|TBD|PENDING|NONE|UNASSIGNED|UNNAMED|NULL|INVALID|REDACTED|CONFIDENTIAL|VACANT|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|NO STREET|N A|NA)\b|^X+$/
  if (city !== 'CORPUS CHRISTI' || !postal || !/^[1-9]\d*[A-Z]?$/.test(number) || missing.test(line))
    throw Error('Missing site or outside Corpus Christi report coverage')
  const unit = / (?:#\s*|(?:STE|SUITE|UNIT|APT) #?)([A-Z0-9-]+)$/.exec(line)
  const hints = [...clean(r.H).matchAll(/(?:^| )(?:#\s*|(?:APT|UNIT|SUITE|STE|BLDG|BUILDING) #?)([A-Z0-9-]+)/g)]
  if (hints.some(m => unit?.[1] !== m[1] || /\b(?:BLDG|BUILDING)\b/.test(m[0])) || /^0+$/.test(unit?.[1]) ||
      (/\b(?:APTS|COND)\b/.test(r.E) && !unit)) throw invalidSourceRecord;
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const dir = /^(?:[NS][EW]?|[EW])$/
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = /^(?:ST|BLVD|DR|RD|AVE|CT|LN|HWY|PL|PKWY|CIR|WAY|LOOP|TRL|TER|CV|EXPY|FWY|PASS|SQ|RUN|TRCE)$/
  const suffix = parts.length > 1 && type.test(parts.at(-1)) ? parts.pop() : null
  const name = parts.join(' ')
  const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(name)
  if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) || missing.test(name) ||
      /\b(?:APT|APARTMENT|SUITE|UNIT|STE|LOT|TRLR|BLDG|BUILDING|P\.?O\.? BOX|[NS][EW]?|[EW])\b/.test(name) ||
      (!route && /\d$/.test(name))) throw invalidSourceRecord;
  return { country_code: 'US', state_code: 'TX', county_name: 'Nueces', city_name: city,
    postal_code: postal[0], plus_four_postal_code: null,
    street_number: number, street_name: name, street_pre_directional_text: pre,
    street_post_directional_text: post, street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit?.[1] || null, route_number: route?.[1] || null }
}

function improvement({ permit_number, issue_date, fields: r }) {
  let kind = { RES: 'ResidentialConstruction', COM: 'CommercialConstruction', ADD: 'BuildingAddition',
    ELECTRICAL: 'Electrical', MECHANICAL: 'MechanicalHVAC', PLUMBING: 'Plumbing', ROOF: 'Roofing',
    GENREPAIR: 'GeneralBuilding', DEMO: 'Demolition' }[r.C]
  if (['RES', 'COM', 'GENREPAIR'].includes(r.C)) {
    if (r.E === 'Pool') kind = 'PoolSpaInstallation'
    if (r.E === 'WinDoor') kind = 'ExteriorOpeningsAndFinishes'
    if (/^(?:3)?SOLAR$/.test(r.D)) kind = 'Solar'
    if (r.D === 'Add') kind = 'BuildingAddition'
    if (r.D === 'SITE') kind = 'SiteDevelopment'
  }
  if (r.C === 'PLUMBING' && r.E === 'Irrigation') kind = 'LandscapeIrrigation'
  if (!kind || !['Issued', 'Closed', 'Open'].includes(r.F)) throw Error('Unsupported permit type or status')
  const result = { permit_number, permit_issue_date: issue_date, improvement_type: kind,
    improvement_status: r.F === 'Issued' ? 'Permitted' : null, completion_date: null, contractor_type: null }
  if (r.C === 'GENREPAIR') result.improvement_action = 'Repair'
  else if (r.C === 'DEMO') result.improvement_action = 'Remove'
  else if (kind === 'BuildingAddition') result.improvement_action = 'Addition'
  else if (r.D === 'RMD') result.improvement_action = 'Alteration'
  else if (r.D === 'New' || (r.C === 'RES' && r.D === 'RPTH' && /\b(?:REPEAT (?:NEW )?HOME|NEW SF)\b/i.test(r.H)))
    result.improvement_action = 'New'
  if (r.Q) {
    const cents = Number(r.Q) * 100
    if (!Number.isFinite(cents) || cents < 0 || Math.abs(Math.round(cents) - cents) > 0.00001)
      throw Error('Invalid permit fee')
    result.fee = Math.round(cents) / 100
  }
  return result
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  if (caps.length !== 1) throw Error('Expected one permit workbook')
  const { name, request } = caps[0]
  const key = /^([a-z]+\d+[a-z0-9]*)-(\d{4}-\d\d-\d\d)$/.exec(name)
  if (!key || request.method !== 'GET' || !request.url.startsWith(publisher) ||
      !pathPattern.test(request.url.slice(publisher.length)) || Object.keys(request.multiValueQueryString || {}).length)
    throw Error('Invalid permit report request')
  const rows = permits(await readCaptureBytes(name), iso(key[2]).slice(0, 7))
  const row = rows.find(x => x.permit_number === key[1].toUpperCase())
  if (!row || row.issue_date !== key[2]) throw invalidSourceRecord;
  const doc = input.capture_documents?.[name]
  if (!doc) throw Error('Use --embed-captures')
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + type, type, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await writeJson('property_improvement', improvement(row))
  await writeJson('normalized_address', propertyAddress(row.fields))
  await writeJson('file', { name: request.url.split('/').at(-1), original_url: request.url })
  for (const type of ['file', 'normalized_address', 'property_improvement'])
    await link(type + '_has_source_http_request', type, 'source_http_request')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // The city's Tax ID is a geographic parcel reference. It is not the
  // numeric property ID used by the district's detail service.
  const tax = row.fields.G
  if (tax && /^\d{4}-\d{4}-\d{4}$/.test(tax) && /[1-9]/.test(tax)) {
    await writeJson('parcel', { parcel_identifier: tax })
    await link('parcel_has_source_http_request', 'parcel', 'source_http_request')
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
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
