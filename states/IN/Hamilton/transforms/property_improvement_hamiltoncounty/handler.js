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
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
          163, 195, 227, 258,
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
// Use only the last revision of each page's direct FlateDecode stream.
function streams(bytes) {
  if (bytes.length > 6000000) throw Error('Oversize PDF')
  let raw = ''
  for (let i = 0; i < bytes.length; i += 2048) raw += String.fromCharCode(...bytes.subarray(i, i + 2048))
  if (!raw.startsWith('%PDF-') || raw.includes('/Encrypt') || !raw.trimEnd().endsWith('%%EOF'))
    throw Error('Invalid PDF')
  const objects = new Map()
  for (const m of raw.matchAll(/(?:^|[\r\n])(\d+) 0 obj\s*<<([\s\S]*?)>>\s*(stream\r?\n|endobj)/g)) {
    objects.set(m[1], { dict: m[2], start: m.index + m[0].length })
  }
  const tree = [...objects.values()].filter((v) => /\/Type\s*\/Pages\b/.test(v.dict))
  if (tree.length !== 1) throw Error('Unsupported page tree')
  const kids = tree[0].dict.match(/\/Kids\s*\[([^\]]+)\]/)?.[1] || ''
  const ids = Array.from(kids.matchAll(/(\d+) 0 R/g), (m) => m[1])
  if (!ids.length || ids.length !== Number(tree[0].dict.match(/\/Count\s*(\d+)/)?.[1]))
    throw Error('Missing PDF pages')
  return ids.map((id) => {
    const page = objects.get(id)?.dict
    const num = page?.match(/\/Contents\s*\[?\s*(\d+) 0 R\s*\]?/)?.[1]
    const obj = objects.get(num),
      length = Number(obj?.dict.match(/\/Length\s*(\d+)/)?.[1])
    if (
      !length ||
      !obj.dict.match(/\/Filter\s*\/FlateDecode/) ||
      !/^\s*endstream/.test(raw.slice(obj.start + length, obj.start + length + 20))
    )
      throw Error('Unsupported page stream')
    return inflate(bytes.subarray(obj.start, obj.start + length))
  })
}
// Hamilton County Plan Commission monthly reports. The date range is
// published for the whole table. There is no day field on a permit.
const months = 'January February March April May June July August September October'.split(' ')
const docs = [30827, 31155, 31895, 32096, 32859, 32948, 33012, 33136, 33422, 33493]
const day = (m) => new Date(Date.UTC(2026, m, 0)).getUTCDate()
const two = (m) => String(m).padStart(2, '0')
const url = (m) =>
  'https://www.hamiltoncounty.in.gov/DocumentCenter/View/' +
  docs[m - 1] +
  '/' +
  months[m - 1] +
  '-Permits-2026'
function monthOf(id) {
  const m = typeof id === 'string' && /^HC[A-Z/]+-\d{5}-(0[1-9]|10)-2026$/.exec(id)
  if (!m) throw Error('Invalid county permit identifier')
  return +m[1]
}
function entries(bytes, m) {
  const pages = streams(bytes),
    rows = [],
    seen = new Set()
  for (const [i, raw] of pages.entries()) {
    const cells = []
    for (const match of raw.matchAll(/([\d.]+) ([\d.]+) Tm\s*<([0-9A-F]+)>Tj/g)) {
      const text = match[3].replace(/..../g, (h) => String.fromCharCode(parseInt(h, 16) + 29)).trim()
      cells.push({ x: Math.round(+match[1]), y: +match[2], text })
    }
    const name = months[m - 1]
    for (const title of [
      'Hamilton County Plan Commission',
      'Monthly Permit Report',
      'Permit #',
      'Project Address',
      'Builder Name',
      'Page ' + (i + 1) + ' of ' + pages.length,
      'Permits for ' + name + ' 01, 2026 to ' + name + ' ' + day(m) + ', 2026',
    ]) {
      if (!cells.some((v) => v.text === title)) throw Error('Unverified monthly permit report: ' + title)
    }
    const ids = cells.filter((v) => v.x === 188)
    if (!ids.length || ids.length !== cells.filter((v) => v.x === 25 && v.y > 50).length)
      throw Error('Incomplete permit table')
    for (const { text: id, y } of ids) {
      if (monthOf(id) !== m || seen.has(id)) throw invalidSourceRecord;
      seen.add(id)
      function cell(x, dy = 0, tolerance = 0.2) {
        const found = cells.filter((v) => v.x === x && Math.abs(v.y - y + dy) <= tolerance)
        if (found.length > 1) throw Error('Ambiguous permit column')
        return found[0]?.text || ''
      }
      const item = {
        request_identifier: id,
        permit_type: cell(25),
        description: cell(28, 18, 3),
        project_address: cell(472),
        applicant: cell(288),
        builder: cell(601),
      }
      if (
        !item.permit_type ||
        !item.project_address ||
        !item.description ||
        Object.values(item).some((x) => /[^ -~]/.test(x))
      )
        throw Error('Missing or invalid permit cells')
      rows.push(item)
    }
  }
  return rows
}
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, city) {
  line = line.replace(/\b(NORTH|EAST|SOUTH|WEST)\b/g, (v) => v[0]).replace(/\.$/, '')
  const bad =
    /^(?:UNKNOWN|VACANT|NONE|NOT AVAILABLE|REDACTED|INVALID|MISSING|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  if (city && bad.test(city)) throw Error('Invalid permit city')
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    BOULEVARD: 'Blvd',
    TRAIL: 'Trl',
    WAY: 'Way',
    PARKWAY: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO ADDRESS|NOT ASSIGNED|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: city,
    state_code: 'IN',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Hamilton',
    country_code: 'US',
    route_number: null,
  }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const c = input.captures.captures,
    id = input.captures.request_identifier,
    m = monthOf(id),
    req = c[0]?.request
  if (
    c.length !== 1 ||
    c[0].name !== 'report' ||
    req?.url !== url(m) ||
    req.method !== 'GET' ||
    req.body != null ||
    Object.keys(req.multiValueQueryString || {}).length
  )
    throw Error('Wrong monthly report')
  const row = entries(readCaptureBytes('report'), m).find((r) => r.request_identifier === id)
  if (!row) throw invalidSourceRecord;
  // Never complete clipped cities or use the issuing office address.
  const [street, place, stateZip, ...other] = row.project_address
    .split(',')
    .map((s) => s.trim().toUpperCase())
  if (
    other.length ||
    (place && !/^[A-Z '-]+$/.test(place)) ||
    (stateZip && !/^I(?:N(?: \d{1,5})?)?$/.test(stateZip))
  )
    throw Error('Ambiguous project address')
  const site = address(street, '', place && stateZip !== undefined ? place : null)
  if (stateZip && /^IN \d{5}$/.test(stateZip)) site.postal_code = stateZip.slice(3)
  const types = {
    'Garage Permit': 'GeneralBuilding',
    'Mini-Barn Permit': 'GeneralBuilding',
    'Single Family Residence Permit': 'ResidentialConstruction',
    'Electrical Permit': 'Electrical',
    'Deck/Gazebo Permit': 'GeneralBuilding',
    'Commercial/Manufacturing': 'CommercialConstruction',
    'Swimming Pool Permit': 'PoolSpaInstallation',
    'Demolition Permit': 'Demolition',
    'Plumbing Permit': 'Plumbing',
    'Mechanical Permit': 'MechanicalHVAC',
  }
  if (!Object.hasOwn(types, row.permit_type)) throw invalidSourceRecord;
  const addition = /\bAddition\b/.test(row.description)
  const improvement = {
    permit_number: id,
    improvement_status: 'Permitted',
    improvement_type: addition ? 'BuildingAddition' : types[row.permit_type],
    improvement_action: addition ? 'Addition' : /Remodeling/.test(row.description) ? 'Alteration' : null,
    completion_date: null,
    contractor_type: null,
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function put(name, obj, edge) {
    await writeJson(name, obj)
    await link(name + '_has_source_http_request', name, 'source_http_request')
    if (edge) await link('property_improvement_has_' + edge, 'property_improvement', name)
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.report,
  )
  await put('property_improvement', improvement)
  await put('normalized_address', site, 'address')
  await put(
    'file',
    {
      name:
        'Hamilton County ' +
        months[m - 1] +
        ' 2026 ' +
        id +
        ' ' +
        row.permit_type +
        ' ' +
        row.description,
      original_url: url(m),
      file_format: 'pdf',
      document_type: 'BuildingPermit',
    },
    'file',
  )
  const company = /^([A-Za-z0-9 .&'-]+,? (?:LLC|Inc\.?|Corp\.?|LP))(?:,|$)/i.exec(row.builder)
  if (company) await put('company', { name: company[1], sunbiz_document_number: null }, 'contractor')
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
