// Village of Montgomery public monthly publications. Fail closed for months
// without a verified published report in this layout.
const reports = {
  '2025-11': '6769',
  '2025-12': '6785',
  '2026-01': '6880',
  '2026-02': '6911',
  '2026-03': '6977',
}
function url(month) {
  if (!Object.hasOwn(reports, month)) throw Error('No supported Montgomery report for ' + month)
  return (
    'https://www.montgomeryil.org/DocumentCenter/View/' +
    reports[month] +
    '/Building-Permit-List-' +
    month.slice(5) +
    month.slice(0, 4)
  )
}
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}
// Bounded RFC 1950/1951 reader for the report's FlateDecode text streams.
// Both CLI sandboxes expose bytes but no PDF text or compression library.
function inflate(bytes) {
  let pos = 16
  const out = []
  function bits(n) {
    if (pos + n > bytes.length * 8 - 32) throw Error('Truncated compressed text')
    let v = 0
    for (let i = 0; i < n; i++, pos++) v |= ((bytes[pos >> 3] >> pos % 8) & 1) << i
    return v
  }
  function decoder(lengths) {
    const tables = Array.from({ length: 16 }, () => new Map())
    let code = 0
    for (let n = 1; n <= 15; n++) {
      code *= 2
      lengths.forEach((len, k) => {
        if (len === n) tables[n].set(code++, k)
      })
      if (code > 2 ** n) throw Error('Invalid Huffman tree')
    }
    return () => {
      let prefix = 0
      for (let n = 1; n <= 15; n++) {
        prefix = 2 * prefix + bits(1)
        if (tables[n].has(prefix)) return tables[n].get(prefix)
      }
      throw Error('Invalid compressed symbol')
    }
  }
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32 || (256 * bytes[0] + bytes[1]) % 31)
    throw Error('Unsupported compression')
  let last = false
  do {
    last = bits(1)
    const mode = bits(2)
    if (mode !== 1 && mode !== 2) throw Error('Unexpected report compression block')
    let literal, distance
    if (mode === 1) {
      literal = decoder(
        Array.from({ length: 288 }, (_, n) => (n < 144 ? 8 : n < 256 ? 9 : n < 280 ? 7 : 8)),
      )
      distance = decoder(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
      const tree = Array(19).fill(0)
      for (let i = 0; i < nc; i++) tree[order[i]] = bits(3)
      const next = decoder(tree),
        lengths = []
      while (lengths.length < nl + nd) {
        const n = next()
        if (n < 16) lengths.push(n)
        else {
          if (n === 16 && !lengths.length) throw Error('Invalid repeat')
          const run = n === 16 ? 3 + bits(2) : n === 17 ? 3 + bits(3) : 11 + bits(7)
          lengths.push(...Array(run).fill(n === 16 ? lengths.at(-1) : 0))
        }
      }
      if (lengths.length !== nl + nd || !lengths[256]) throw Error('Invalid compressed text tree')
      literal = decoder(lengths.slice(0, nl))
      distance = decoder(lengths.slice(nl))
    }
    while (true) {
      if (out.length > 200000) throw Error('Oversized report stream')
      const symbol = literal()
      if (symbol === 256) break
      if (symbol < 256) {
        out.push(symbol)
        continue
      }
      if (symbol > 285) throw Error('Invalid length')
      const i = symbol - 257
      const length =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
          131, 163, 195, 227, 258,
        ][i] + bits(i === 28 ? 0 : Math.max(0, (i >> 2) - 1))
      const d = distance(),
        extra = Math.max(0, (d >> 1) - 1)
      const offset = d < 4 ? d + 1 : 1 + ((2 + (d % 2)) << extra) + bits(extra)
      if (d >= 30 || offset > out.length) throw Error('Invalid distance')
      for (let j = 0; j < length; j++) out.push(out[out.length - offset])
    }
  } while (!last)
  let a = 1,
    b = 0
  for (const v of out) {
    a = (a + v) % 65521
    b = (b + a) % 65521
  }
  if (
    Math.ceil(pos / 8) + 4 !== bytes.length ||
    bytes.slice(-4).reduce((n, v) => 256 * n + v, 0) !== 65536 * b + a
  )
    throw Error('Corrupt PDF stream')
  return out.map((v) => String.fromCharCode(v)).join('')
}
function pages(bytes) {
  if (bytes.length > 3000000) throw Error('Oversized report')
  let raw = ''
  for (let i = 0; i < bytes.length; i += 2048)
    raw += String.fromCharCode(...bytes.subarray(i, i + 2048))
  if (!raw.startsWith('%PDF-') || raw.includes('/Encrypt'))
    throw Error('Expected public PDF report')
  const streams = new Map()
  for (const s of raw.matchAll(
    /\b(\d+) 0 obj\s*<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r?\n/g,
  )) {
    const start = s.index + s[0].length
    if (streams.has(s[1]) || +s[2] > 65000) throw Error('Unexpected stream')
    streams.set(s[1], bytes.subarray(start, start + Number(s[2])))
  }
  const result = []
  for (const m of raw.matchAll(/\/Contents\s*(\[[\d R\s]+\]|\d+ 0 R)\/CropBox\[0 0 792 612\]/g)) {
    const refs = Array.from(m[1].matchAll(/(\d+) 0 R/g), (x) => x[1])
    if (refs.length > 32 || result.length > 60) throw Error('Unexpected page structure')
    const data = refs.map((id) => inflate(streams.get(id))).join('')
    if (!data.includes(' T') && !data.includes('Tj')) continue
    const cells = []
    for (const t of data.matchAll(/\bBT\s+([\s\S]*?)\bET\b/g)) {
      const p = /([\d.]+) ([\d.]+) Td/.exec(t[1])
      if (!p) throw Error('Unsupported report coordinates')
      // The embedded fonts encode the printable ASCII repertoire from CID 3.
      let value = ''
      for (const v of t[1].matchAll(/<([0-9A-Fa-f]+)>|\bTD\b/g)) {
        if (!v[1]) {
          value += ' '
          continue
        }
        if (v[1].length % 4) throw Error('Unsupported glyph sequence')
        for (let i = 0; i < v[1].length; i += 4)
          value += String.fromCharCode(parseInt(v[1].slice(i, i + 4), 16) + 29)
      }
      cells.push({ x: +p[1], y: +p[2], value: value.trim().replace(/\s+/g, ' ') })
    }
    if (cells.length) result.push(cells)
  }
  return result
}
function permits(bytes, month) {
  const sheets = pages(bytes),
    seen = new Set(),
    rows = []
  const label =
    'January February March April May June July August September October November December'.split(
      ' ',
    )[Number(month.slice(-2)) - 1] +
    ', ' +
    month.slice(0, 4)
  let count
  for (const [page, cells] of sheets.entries()) {
    if (
      cells[1].value !== page + 1 + '/' + sheets.length ||
      cells[2].value !== 'Permits Issued - ALL BUILDING' + label
    )
      throw Error('Mismatched report or page order: ' + cells[2].value)
    if (
      page === 0 &&
      cells
        .slice(4, 12)
        .map((c) => c.value)
        .join('|') !== 'Permit|Type|Address|Parcel|Applicant|Issued|Const. Value|Usage'
    )
      throw invalidSourceRecord;
    for (const [i, c] of cells.entries()) {
      if (c.value === 'Total Permits:') count = Number(cells[i + 1].value)
      if (Math.abs(c.x - 30.24) > 0.1 || !/^P?\d\d-\d+$/.test(c.value)) continue
      if (seen.has(c.value)) throw Error('Duplicate permit')
      seen.add(c.value)
      function field(x) {
        const a = cells.filter((v) => Math.abs(v.x - x) < 0.1 && Math.abs(v.y - c.y) < 1)
        if (a.length !== 1) throw Error('Ambiguous permit columns ' + c.value + ' ' + x)
        return a[0].value
      }
      const pin = field(310.56)
      if (!/^\d{10}$/.test(pin)) throw invalidSourceRecord;
      // Montgomery spans Kane and Kendall. 14 = Sugar Grove, 15 = Aurora.
      if (!/^(?:14|15)/.test(pin)) continue
      const day = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(field(511.35))
      if (!day || day[3] + '-' + day[1] !== month) throw Error('Wrong issue month')
      const row = {
        permit: c.value,
        pin,
        issued: date(month + '-' + day[2]),
        street: field(184.023),
        type: field(93.81),
        usage: field(676.44),
      }
      if (!row.street || !row.type || !/^[\x20-\x7E]+$/.test(row.street + row.type))
        throw invalidSourceRecord;
      rows.push(row)
    }
  }
  if (!count || count !== seen.size) throw Error('Incomplete report ' + seen.size + ' of ' + count)
  return rows
}
const pinPattern = /^(?!0{10}$)\d{10}$/
const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function siteAddress(line) {
  const bad =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NO ADDRESS|NOT AVAILABLE|NO SITUS|UNAVAILABLE|NO NAME|NONE|NULL|UNDETERMINED|NOT ASSIGNED|UNDEVELOPED|WITHHELD|REDACTED|PENDING|PLACEHOLDER|NA|MISSING|CONFIDENTIAL|PO BOX)\b/
  const site = clean(line).replaceAll('.', '')
  const m =
    /^((?:0*[1-9]\d*[A-Z]?|\d{1,3}[NSEW]\d{3,4})) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      site,
    )
  if (!m || bad.test(site)) throw invalidSourceRecord;
  const parts = m[2].split(' '),
    dir = /^(N|NE|NW|S|SE|SW|E|W)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const full = {
    STREET: 'ST',
    LANE: 'LN',
    AVENUE: 'AVE',
    ROAD: 'RD',
    COURT: 'CT',
    PLACE: 'PL',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  }
  const suffixes =
    'St Ln Ave Rd Ct Pl Dr Cir Blvd Pkwy Ter Trl Sq Way Path Walk Run Loop Xing Pt Trce Plz Hwy Aly Row Hts Grv Gln Rdg Cv Crk Mnr Park'.split(
      ' ',
    )
  const last = parts.at(-1)
  const suffix = suffixes.find((x) => x.toUpperCase() === (full[last] || last))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  const route = /^(?:IL |US |STATE )?(?:ROUTE|RTE|HWY) (\d+[A-Z]?)$/.exec(name)
  if (
    (!suffix && !route) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    dir.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|REAR|FL|AND|OR|FLOOR|RD|DR|LN|AVE|BLVD|CT|PL|STREET|ROAD|DRIVE)\b/.test(
      name,
    ) ||
    (!route && /\b\d+\b/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'IL',
    county_name: 'Kane',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: route?.[1] || null,
  }
}
function context({ input, writeJson, writeRelationship }, id) {
  if (!pinPattern.test(id) || [input.parcel?.parcel_identifier].some((v) => v != null && v !== id))
    throw invalidSourceRecord;
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  const put = async (type, data, name = type, source = 'source_http_request') => {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, source)
    return name
  }
  return { link, put }
}
async function mapPreparedRecord(h) {
  const captures = h.input.captures.captures,
    c = captures[0],
    id = h.input.captures.request_identifier
  const month = Object.keys(reports).find((m) => url(m) === c.request.url)
  if (
    !month ||
    captures.length !== 1 ||
    c.name !== 'report' ||
    c.request.method !== 'GET' ||
    Object.keys(c.request.multiValueQueryString || {}).length
  )
    throw invalidSourceRecord;
  const data = permits(await h.readCaptureBytes('report'), month)
  const r = data.find((v) => v.permit === id)
  if (!r) throw Error('Missing permit in published report')
  // Reports print the street only. Do not supply city or postal data from
  // the issuer, a separate parcel record, or the applicant.
  const address = siteAddress(r.street)
  const types = {
    REROOF: 'Roofing',
    'WINDOWS/DOORS': 'ExteriorOpeningsAndFinishes',
    SIDING: 'ExteriorOpeningsAndFinishes',
    DRIVEWAY: 'DrivewayPermit',
    SOLAR: 'Solar',
    FENCE: 'Fencing',
    'RESIDENTIAL ALTERATION': 'ResidentialConstruction',
    'RESIDENTIAL ELECTRIC SERVICE': 'Electrical',
    'COMMERCIAL ELECTRIC SERVICE': 'Electrical',
    'RESIDENTIAL EV CHARGER': 'Electrical',
    'PARKING LOT': 'SiteDevelopment',
    GRADING: 'SiteDevelopment',
    'RESIDENTIAL DEMOLITION': 'Demolition',
    'COMMERCIAL DEMOLITION': 'Demolition',
    'COMMERCIAL NEW CONSTRUCTION': 'CommercialConstruction',
    DECK: 'GeneralBuilding',
    SHED: 'GeneralBuilding',
    'ACCESSORY STRUCTURE': 'GeneralBuilding',
    'TEMP CONSTRUCTIONTRAILER': 'GeneralBuilding',
    'SIGN - PERMANENT': 'GeneralBuilding',
  }
  const type = types[clean(r.type)]
  if (!type) throw Error('Unsupported building permit type')
  const action = /Demolition/.test(r.type)
    ? 'Remove'
    : /New Construction/.test(r.type)
      ? 'New'
      : /Alteration/.test(r.type)
        ? 'Alteration'
        : null
  const { link, put } = context(h, r.pin)
  await h.writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    h.input.capture_documents.report,
  )
  await put('property_improvement', {
    improvement_type: type,
    improvement_status: 'Permitted',
    permit_number: r.permit,
    permit_issue_date: r.issued,
    improvement_action: action,
    contractor_type: null,
    completion_date: null,
  })
  await put('normalized_address', address)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await put('file', {
    name: 'Montgomery building permit ' + r.permit + ' ' + r.type,
    original_url: c.request.url,
    document_type: 'BuildingPermit',
    file_format: 'pdf',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  await put('parcel', { parcel_identifier: r.pin })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  const property = {
    parcel_identifier: r.pin,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (['Residential', 'Commercial', 'Industrial'].includes(r.usage))
    property.property_usage_type = r.usage
  await put('property', property)
  await link('property_has_property_improvement', 'property', 'property_improvement')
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
