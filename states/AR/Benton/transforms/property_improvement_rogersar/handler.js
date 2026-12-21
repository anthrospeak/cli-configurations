// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Bad zlib header')
  let pos = 16
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page')
    const i = pos >> 3,
      offset = pos & 7
    pos += n
    return ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) & ((1 << n) - 1)
  }
  function tree(lengths) {
    const codes = []
    let code = 0
    for (let len = 1; len <= 15; len++) {
      const table = []
      lengths.forEach((v, i) => {
        if (v === len) table[code++] = i
      })
      codes[len] = table
      code *= 2
    }
    return () => {
      let n = 0
      for (let i = 1; i <= 15; i++) {
        n = n * 2 + bits(1)
        if (codes[i][n] !== undefined) return codes[i][n]
      }
      throw Error('Invalid PDF Huffman code')
    }
  }
  const out = []
  function append(c) {
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized statement page')
    out.push(c)
  }
  let final
  do {
    final = bits(1)
    const type = bits(2)
    if (type === 3) throw Error('Reserved block type')
    if (!type) {
      pos = (pos + 7) & ~7
      let n = bits(16)
      if (bits(16) !== 65535 - n) throw Error('Stored block length')
      while (n--) append(bits(8))
      continue
    }
    let literal, distance
    if (type === 1) {
      literal = tree(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const sizes = []
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(0, nc))
        sizes[i] = bits(3)
      const symbol = tree(sizes),
        lengths = []
      while (lengths.length < nl + nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          const n = k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7)
          for (let i = 0; i < n; i++) lengths.push(k === 16 ? lengths[lengths.length - 1] : 0)
        }
      }
      literal = tree(lengths.slice(0, nl))
      distance = tree(lengths.slice(nl))
    }
    for (;;) {
      const k = literal()
      if (k === 256) break
      if (k < 256) {
        append(k)
        continue
      }
      if (k > 285) throw Error('Invalid length')
      const size =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
          163, 195, 227, 258,
        ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      for (let i = 0; i < size; i++) append(out[out.length - back])
    }
  } while (!final)
  let a = 1,
    b = 0
  for (const c of out) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
    throw Error('Page checksum failed')
  return binary(out)
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// Rogers' report exporter uses embedded one-byte TrueType fonts and a ToUnicode
// map per font. Read text at the original coordinates, in page-tree order.
function pages(bytes) {
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete report')
  const objects = new Map()
  for (const m of pdf.matchAll(/^(\d+) 0 obj\s*\n([\s\S]*?)^endobj/gm)) {
    if (objects.has(m[1])) throw Error('Ambiguous PDF object')
    objects.set(m[1], m[2])
  }
  function stream(id) {
    const obj = objects.get(id)
    const len = Number(obj.match(/\/Length (\d+)/)?.[1])
    const m = /stream\r?\n/.exec(obj)
    if (!m || !len || !obj.includes('/FlateDecode')) throw Error('Unexpected report compression')
    const pos = m.index + m[0].length
    return inflate(Uint8Array.from(obj.slice(pos, pos + len), (c) => c.charCodeAt(0)))
  }
  const fonts = new Map()
  function cmap(id) {
    if (!fonts.has(id)) {
      const map = {}
      const table = stream(objects.get(id).match(/\/ToUnicode (\d+) 0 R/)[1])
      for (const [, start, end, ch] of table.matchAll(/<([\da-f]{2})> <([\da-f]{2})> <([\da-f]{4})>/gi))
        for (let i = parseInt(start, 16); i <= parseInt(end, 16); i++)
          map[i] = String.fromCharCode(parseInt(ch, 16) + i - parseInt(start, 16))
      fonts.set(id, map)
    }
    return fonts.get(id)
  }
  const root = [...objects.values()].find((o) => o.includes('/Type /Pages'))
  const ids = [...root.match(/\/Kids\s*\[([^\]]+)\]/)[1].matchAll(/(\d+) 0 R/g)]
  if (!ids.length || ids.length !== Number(root.match(/\/Count (\d+)/)[1]))
    throw Error('Incomplete page tree')
  return ids.map(([, id]) => {
    const page = objects.get(id)
    const resources = objects.get(page.match(/\/Resources (\d+) 0 R/)[1])
    const fm = {}
    for (const [, key, ref] of resources.match(/\/Font\s*<<([^>]+)>>/)[1].matchAll(/\/(\w+) (\d+) 0 R/g))
      fm[key] = cmap(ref)
    const content = stream(page.match(/\/Contents\s*\[\s*(\d+) 0 R\s*\]/)[1])
    let x, y, font
    const cells = []
    for (const line of content.split(/\r?\n/)) {
      const args = line.trim().split(/\s+/)
      const op = args.pop()
      if (op === 'Tm') {
        x = +args[4]
        y = +args[5]
      }
      if (op === 'Td') {
        x += +args[0]
        y += +args[1]
      }
      if (op === 'Tf') font = fm[args[0].slice(1)]
      if (op !== 'Tj' && op !== 'TJ') continue
      let text = ''
      for (const [, s] of line.matchAll(/\(((?:\\.|[^\\()])*)\)/g)) {
        const raw = s.replace(/\\([0-7]{1,3}|.)/g, (_, v) =>
          /^[0-7]/.test(v) ? String.fromCharCode(parseInt(v, 8)) : v,
        )
        for (const c of raw) {
          const letter = font[c.charCodeAt(0)]
          if (letter === undefined) throw Error('Unmapped report glyph')
          text += letter
        }
      }
      const prev = cells.at(-1)
      if (prev && Math.abs(prev.x - x) < 0.01 && Math.abs(prev.y - y) < 0.01) prev.text += text
      else cells.push({ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, text })
    }
    return cells.filter((c) => c.text.trim())
  })
}
const origin = 'https://www.rogersar.gov'
const route =
  /^\/DocumentCenter\/View\/\d+\/Weekly-Report---([A-Za-z]+)-(\d{1,2})-(?:([A-Za-z]+)-)?(\d{1,2})-(\d{4})$/
const permit = /^[A-Z]{2,6}\d{2}-\d{3,6}$/
const day = (ms) => new Date(ms).toISOString().slice(0, 10)
function date(text) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text)
  if (!m) throw Error('Missing report date')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (day(Date.parse(iso)) !== iso) throw invalidSourceRecord;
  return iso
}
function week(path) {
  const [, a, d, b, e, y] = route.exec(path)
  const month = (s) =>
    'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(s.slice(0, 3).toLowerCase())
  const m = month(a),
    n = b ? month(b) : m
  const start = Date.UTC(Number(y) - (m > n ? 1 : 0), m, +d)
  const end = Date.UTC(+y, n, +e)
  if (m < 0 || n < 0 || end - start !== 4 * 86400000 || new Date(start).getUTCDay() !== 1)
    throw invalidSourceRecord;
  return [day(start - 86400000), day(end + 86400000)]
}
function report(bytes, path) {
  const pp = pages(bytes)
  const [from, to] = week(path)
  const first = pp[0].map((c) => c.text.trim())
  const dates = first.indexOf('Date Range (Issued Date)')
  if (
    !first.includes('Building Permit Details') ||
    !first.includes('City of Rogers') ||
    dates < 0 ||
    date(first[dates + 1]) !== from ||
    date(first[dates + 3]) !== to
  )
    throw invalidSourceRecord;
  const rows = []
  const unique = new Set()
  pp.forEach((cells, i) => {
    if (
      !cells.some((c) => c.text === 'Page ' + (i + 1) + ' of ' + pp.length) ||
      !cells.some((c) => c.text === 'Fees Due' && c.x === 574.2)
    )
      throw Error('Unexpected permit report layout')
    for (const id of cells.filter((c) => c.x === 18 && permit.test(c.text))) {
      const read = (left, right, dy = 0) =>
        cells
          .filter((c) => c.x >= left && c.x < right && Math.abs(c.y - id.y + dy) < 0.1)
          .sort((a, b) => a.x - b.x)
          .map((c) => c.text)
          .join('')
          .trim()
      const address = read(100, 312)
      const type = read(18, 312, 24)
      const issued = date(read(700, 780))
      const due = read(540, 620)
      const parties = cells
        .filter((c) => c.x >= 312 && c.x < 460 && id.y - c.y >= 0 && id.y - c.y < 22)
        .sort((a, b) => b.y - a.y || a.x - b.x)
        .map((c) => c.text)
        .join('')
        .trim()
      if (!type || issued < from || issued > to || unique.has(id.text) || !/^\$[\d,]+\.\d\d$/.test(due))
        throw invalidSourceRecord;
      unique.add(id.text)
      rows.push({
        number: id.text,
        address,
        type,
        issued,
        parties,
        fee: Number(due.slice(1).replace(/,/g, '')),
      })
    }
  })
  const total = pp.at(-1).find((c) => c.text.trim() === 'Total Number of Permits')
  const count = pp.at(-1).filter((c) => c.x > 300 && c.x < 355 && Math.abs(c.y - total?.y) < 1)
  if (count.length !== 1 || Number(count[0].text) !== rows.length)
    throw invalidSourceRecord;
  return rows
}
// Business licenses and plan reviews do not evidence a construction permit.
function construction(row) {
  return (
    /^(?:Residential|Commercial) /.test(row.type) && !/Plan Review|License|Registration/i.test(row.type)
  )
}
const suffixes =
  'Ave Blvd Cir Ct Cv Crk Dr Expy Grv Hts Hwy Ln Loop Pass Pkwy Pl Plz Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing Walk Aly Bnd Vw Hl Gln Mnr Mdw Vly Park Lndg Spgs Lk Pike Path Row Byp'.split(
    ' ',
  )
const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
function situs(line, city, zip, plus) {
  let raw = tidy(line).toUpperCase()
  if (
    /\b(?:NULL|NONE|UNKNOWN|TBD|VACANT|NO ADDRESS|UNASSIGNED|UNNAMED|UNAVAILABLE|MULTIPLE|NOT ASSIGNED|UNDETERMINED|P\.?O\.? BOX)\b/.test(
      raw,
    )
  )
    throw invalidSourceRecord;
  const unit = raw.match(/\s+(?:#\s*|(?:UNIT|APT|STE|SUITE)\s+#?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/)
  if (unit) raw = raw.slice(0, unit.index)
  if (/\b(?:UNIT|APT|STE|SUITE|BLDG|BUILDING)\b|[^A-Z0-9 '-]/.test(raw)) throw invalidSourceRecord;
  const tokens = raw.split(' ')
  const number = tokens.shift()
  const pre = direction.test(tokens[0]) ? tokens.shift() : null
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null
  const long = {
    STREET: 'ST',
    ROAD: 'RD',
    DRIVE: 'DR',
    COURT: 'CT',
    AVENUE: 'AVE',
    CIRCLE: 'CIR',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
    TERRACE: 'TER',
    PLACE: 'PL',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
    HIGHWAY: 'HWY',
  }
  const last = tokens.at(-1)
  const suffix = suffixes.find((s) => s.toUpperCase() === (long[last] || last))
  if (suffix) tokens.pop()
  const town = tidy(city).toUpperCase()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !tokens.length ||
    tokens.some((t) => direction.test(t)) ||
    !/[A-Z]/.test(tokens.join(' ')) ||
    /^(?:UNKNOWN|NULL|TBD|NONE)$/.test(town) ||
    !/^[A-Z '-]*$/.test(town) ||
    (zip && (!/^\d{5}$/.test(zip) || zip === '00000')) ||
    (plus && !/^\d{4}$/.test(plus))
  )
    throw Error('Invalid site components')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: tokens.join(' '),
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: null,
    city_name: town || null,
    county_name: 'Benton',
    state_code: 'AR',
    country_code: 'US',
    postal_code: zip || null,
    plus_four_postal_code: plus || null,
  }
}
function writer({ input, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function evidence(key, request) {
    await writeJson('request_' + key, request)
    await link('source_http_request_has_source_document', 'request_' + key, input.capture_documents[key])
  }
  async function emit(type, name, data, ...keys) {
    await writeJson(name, data)
    for (const key of keys) await link(type + '_has_source_http_request', name, 'request_' + key)
  }
  return { link, evidence, emit }
}
const tidy = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function work(type) {
  if (/Electric/i.test(type)) return 'Electrical'
  if (/Mechanical/i.test(type)) return 'MechanicalHVAC'
  if (/Plumbing/i.test(type)) return 'Plumbing'
  if (/Pool|Spa\b/i.test(type)) return 'PoolSpaInstallation'
  if (/Solar/i.test(type)) return 'Solar'
  if (/Roof/i.test(type)) return 'Roofing'
  if (/Fence/i.test(type)) return 'Fencing'
  if (/Demolition/i.test(type)) return 'Demolition'
  if (/Building|Tenant Finish/i.test(type))
    return type.startsWith('Commercial') ? 'CommercialConstruction' : 'ResidentialConstruction'
  return null
}
function action(type) {
  if (/Repair\/Repl/.test(type)) return null
  if (/\bNew\b/.test(type)) return 'New'
  if (/\bAddition\b/.test(type)) return 'Addition'
  if (/\bRepair\b/.test(type)) return 'Repair'
  if (/Change Out|\bRepl(?:ace(?:ment)?)?\b/.test(type)) return 'Replacement'
  if (/Remodel|Finish Out/.test(type)) return 'Alteration'
  if (/Demolition/.test(type)) return 'Remove'
  return null
}
async function mapPreparedRecord(ctx) {
  const { input, readCaptureBytes } = ctx
  const [capture] = input.captures.captures
  const req = capture?.request
  const path = req?.url?.slice(origin.length)
  if (
    input.captures.captures.length !== 1 ||
    capture.name !== 'report' ||
    req.method !== 'GET' ||
    !req.url.startsWith(origin) ||
    !route.test(path) ||
    Object.keys(req.multiValueQueryString ?? {}).length
  )
    throw invalidSourceRecord;
  const r = report(await readCaptureBytes('report'), path).find(
    (row) => row.number === input.captures.request_identifier,
  )
  if (!r || !construction(r)) throw Error('No unique construction permit')
  // City of Rogers is the issuer. No city or ZIP appears in the Address column.
  const address = situs(r.address)
  const { link, evidence, emit } = writer(ctx)
  await evidence('report', req)
  await emit('normalized_address', 'address', address, 'report')
  await emit(
    'property_improvement',
    'improvement',
    {
      permit_number: r.number,
      permit_issue_date: r.issued,
      improvement_status: 'Permitted',
      improvement_type: work(r.type),
      improvement_action: action(r.type),
      contractor_type: null,
      completion_date: null,
      fee: r.fee,
    },
    'report',
  )
  await link('property_improvement_has_address', 'improvement', 'address')
  await emit(
    'file',
    'file',
    {
      original_url: req.url,
      name: 'Rogers Building Permit Details ' + r.number + ' ' + r.type,
      file_format: 'pdf',
    },
    'report',
  )
  await link('property_improvement_has_file', 'improvement', 'file')
  // The right side of the printed slash is owner data. No slash means the
  // contractor column may have been clipped in the report.
  const contractor = r.parties.split('/')[0].trim()
  if (
    r.parties.includes('/') &&
    /\b(?:LLC|INC\.?|LTD\.?|CORP\.?|COMPANY|ELECTRIC|PLUMBING|CONSTRUCTION|HEATING|BUILDERS|POOLS|ROOFING|HEAT & AIR|POWER & AIR|MECHANICAL|SYSTEMS)\b/i.test(
      contractor,
    )
  ) {
    await emit('company', 'contractor', { name: contractor, sunbiz_document_number: null }, 'report')
    await link('property_improvement_has_contractor', 'improvement', 'contractor')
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
