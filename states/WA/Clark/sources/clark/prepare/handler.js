// Weekly links published at https://clark.wa.gov/community-development/data-and-reports
const reports = {
  '2026-11-01':
    'https://clark.wa.gov/sites/default/files/media/document/2026-11/building-permits-11-1-26.pdf',
  '2026-11-08':
    'https://clark.wa.gov/sites/default/files/media/document/2026-11/building-permits-11-8-26.pdf',
  '2026-11-15':
    'https://clark.wa.gov/sites/default/files/media/document/2026-11/building-permits-11-15-26.pdf',
  '2026-11-22':
    'https://clark.wa.gov/sites/default/files/media/document/2026-11/building-permits-11-22-26.pdf',
  '2026-11-29':
    'https://clark.wa.gov/sites/default/files/media/document/2026-12/building-permits-11-30-26.pdf',
  '2026-12-06':
    'https://clark.wa.gov/sites/default/files/media/document/2026-12/building-permits-12-7-26.pdf',
}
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
      if ((size ^ read(16)) !== 65535 || length + size > output.length) throw Error('Bad stored block')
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

const upper = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const dirs = /^(N|E|S|W|NE|NW|SE|SW)$/
const suffixes = {
  ST: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  BLVD: 'Blvd',
  RD: 'Rd',
  WAY: 'Way',
  CT: 'Ct',
  DR: 'Dr',
  PL: 'Pl',
  LN: 'Ln',
  LOOP: 'Loop',
  TER: 'Ter',
  PKWY: 'Pkwy',
  CIR: 'Cir',
  HWY: 'Hwy',
  TRL: 'Trl',
  PLZ: 'Plz',
  PATH: 'Path',
  SQ: 'Sq',
  ALY: 'Aly',
}
function address(line, city, zip, sub = '') {
  const raw = upper(line)
  const parts = /^([1-9]\d{0,5}[A-Z]?) (.+?) (\w+)(?: (?:UNIT |APT |STE |# ?)([A-Z\d-]+))?$/.exec(raw)
  if (!parts || !Object.hasOwn(suffixes, parts[3]))
    throw Error('Unrecognized Clark site street or number')
  const words = parts[2].split(' ')
  const dir = dirs.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  const unit = upper(sub).replace(/^(?:UNIT |APT |STE |# ?)/, '')
  if (
    (parts[4] && unit && parts[4] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    [parts[4], unit].some((v) => v && /^(?:N\/A|NONE|UNKNOWN|NULL|TBD|0+)$/.test(v))
  )
    throw Error('Conflicting or placeholder unit')
  const town = upper(city),
    postal = upper(zip)
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    words.some((w) => dirs.test(w)) ||
    /\b(?:UNKNOWN|NULL|TBD|NONE|UNASSIGNED|UNNAMED|UNIT|APT|STE|VACANT|MULTIPLE|NO ADDRESS|UNAVAILABLE)\b/.test(
      name + ' ' + town,
    ) ||
    (town && !/^[A-Z][A-Z '-]*$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw Error('Invalid property address')
  return {
    street_number: parts[1],
    street_pre_directional_text: dir,
    street_name: name,
    street_suffix_type: suffixes[parts[3]],
    street_post_directional_text: null,
    unit_identifier: parts[4] || unit || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Clark',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.slice(-4) && postal.length > 5 ? postal.slice(-4) : null,
  }
}
// Only Clark Community Development's tabular Building Permits Issued reports.
// Page streams contain plain text at fixed column coordinates. Check the page
// footers and printed grand total before using any row from a report.
function iso(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  const day = m && m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (!validDate(day)) throw Error('Invalid issue date')
  return day
}
function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.subarray(i, i + 4096))
  return s
}
const numberPattern = /^[A-Z]{3}-\d{4}-\d{5}$/
function extract(bytes) {
  if (bytes.length > 5000000) throw Error('Oversize permit report')
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete Clark PDF')
  const pages = new Map(),
    seen = new Set(),
    rows = []
  let total, week, end
  for (const m of pdf.matchAll(/<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r?\n/g)) {
    const offset = m.index + m[0].length
    const stream = binary(inflate(bytes.subarray(offset, offset + Number(m[1]))))
    if (!stream.includes('Permit Number')) continue
    const cells = []
    for (const match of stream.matchAll(/\bBT\s+([\s\S]*?)\s+ET\b/g)) {
      const t = match[1].replace(/<<\/MCID \d+\s*>>/g, ''),
        pos = /([\d.]+) ([\d.]+) T[md]\b/.exec(t)
      if (!pos) continue
      const x = Math.round(Number(pos[1])),
        y = Math.round(Number(pos[2]))
      if (![9, 301, 351, 395, 443, 522, 572].includes(x)) continue
      const text = [...t.matchAll(/\(((?:\\.|[^()\\])*)\)/g)]
        .map((p) => p[1])
        .join('')
        .replace(/\\240/g, ' ')
        .replace(/\\([()\\])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim()
      if (/<[^>]*>|\\/.test(t.replace(/\\(?:240|[()\\])/g, ''))) throw Error('Unsupported text encoding')
      cells.push({ x, y, text })
    }
    const header = cells.find((c) => c.x === 9 && c.text === 'Permit Number')
    if (
      !header ||
      !cells.some((c) => c.x === 443 && c.y === header.y && c.text === 'Address') ||
      !cells.some((c) => c.x === 522 && c.y === header.y && c.text === 'Issued')
    )
      throw Error('Changed Clark report layout')
    const footer = cells.find((c) => c.x === 9 && /^\d+ of \d+$/.test(c.text))
    if (!footer || pages.size >= 120) throw Error('Missing page number')
    const [page, count] = footer.text.split(' of ').map(Number)
    if (pages.has(page) || page < 1 || page > count) throw Error('Conflicting page numbers')
    pages.set(page, count)
    if (page === 1) {
      if (!stream.includes('Building Permits Issued')) throw Error('Wrong permit report')
      const dates = cells
        .filter((c) => [301, 351, 395].includes(c.x) && c.y === 577)
        .map((c) => c.text)
        .join(' ')
        .split(' through ')
      week = iso(dates?.[0])
      end = iso(dates?.[1])
      if (Date.parse(end) - Date.parse(week) !== 7 * 86400000) throw Error('Unexpected issue week')
    }
    let row
    for (const { x, y, text } of cells) {
      if (x === 9) {
        row = null
        const grand = /^Total Issued Permits: (\d+)$/.exec(text)
        if (grand) {
          if (total !== undefined) throw Error('Duplicate permit total')
          total = Number(grand[1])
        }
        if (!numberPattern.test(text)) continue
        if (seen.has(text)) throw Error('Duplicate permit number')
        seen.add(text)
        row = { permit_number: text, y, site: '', scope: '' }
        rows.push(row)
      } else if (row && x === 443) {
        if (!row.site && row.y !== y) throw Error('Misaligned address')
        row.site = (row.site + ' ' + text).trim()
      } else if (row && x === 522) {
        if (row.issued || row.y !== y) throw Error('Ambiguous issue date')
        row.issued = iso(text)
      } else if (row && x === 572) row.scope = (row.scope + ' ' + text).trim()
    }
  }
  if (
    !week ||
    pages.size === 0 ||
    [...pages.values()].some((n) => n !== pages.size) ||
    rows.length !== total ||
    rows.some((r) => !r.issued || r.issued < week || r.issued >= end)
  )
    throw Error('Incomplete weekly issue report')
  return { week, end, rows }
}
function reportFor(day) {
  if (!validDate(day)) throw Error('Invalid date')
  const week = new Date(Date.parse(day) - new Date(day).getUTCDay() * 86400000)
    .toISOString()
    .slice(0, 10)
  if (!Object.hasOwn(reports, week)) throw Error('No verified Clark County report for this issue week')
  return week
}
function permit(r) {
  const kind = r.permit_number.split('-')[0]
  // Restrict to actual construction permit classes. Leave reviews, title
  // elimination and administrative cases in the report, not the output.
  const types = {
    NHC: 'ResidentialConstruction',
    MCH: 'MechanicalHVAC',
    ADS: 'GeneralBuilding',
    CME: 'CommercialConstruction',
    DEM: 'Demolition',
    FSP: 'FireProtectionSystem',
    FEX: 'FireProtectionSystem',
    FAL: 'FireProtectionSystem',
    RSW: 'GeneralBuilding',
    APS: 'DrivewayPermit',
  }
  if (!Object.hasOwn(types, kind) || /Administrative|Review Only|Title Elimination/i.test(r.scope))
    throw Error('Outside construction permit coverage')
  const m = /^([^,]+), ([A-Z '-]+), WA (98\d{3})$/.exec(r.site)
  if (!m) throw Error('Incomplete project address')
  const site = address(m[1], m[2], m[3])
  const improvement = {
    permit_number: r.permit_number,
    permit_issue_date: r.issued,
    improvement_type: types[kind],
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  if (kind === 'NHC' || r.scope === 'New') improvement.improvement_action = 'New'
  if (kind === 'DEM') improvement.improvement_action = 'Remove'
  if (r.scope === 'Repair') improvement.improvement_action = 'Repair'
  if (/^(Remodel|Tenant Improvement)/.test(r.scope)) improvement.improvement_action = 'Alteration'
  return { site, improvement }
}
function select(report, week, number, issued) {
  if (report.week !== week) throw Error('Conflicting reporting period')
  const rows = report.rows.filter((r) => r.permit_number === number && r.issued === issued)
  if (rows.length !== 1) throw Error('Missing or ambiguous issued permit')
  return permit(rows[0])
}
async function load(tools, week) {
  const response = await tools.http.get(reports[week])
  if (response.status !== 200 || response.type !== 'application/pdf')
    throw Error('Clark issue report HTTP ' + response.status)
  return response
}
export async function list({ from, to, tools, params, ...extra }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(extra).length ||
    from > to ||
    reportFor(from) !== reportFor(to)
  )
    throw Error('Use dates only within a single published week')
  const week = reportFor(from)
  const report = extract((await load(tools, week)).body)
  if (report.week !== week) throw Error('Unexpected report week')
  const rows = [],
    gaps = []
  for (const r of report.rows) {
    if (r.issued < from || r.issued > to) continue
    try {
      permit(r)
    } catch (e) {
      gaps.push(r.permit_number + ' ' + e.message)
      continue
    }
    rows.push({ permit_number: r.permit_number, issued: r.issued })
  }
  return { rows, gaps, listed_count: rows.length, portal_total: rows.length + gaps.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Array.isArray(input) ||
    Object.keys(input).sort().join() !== 'issued,permit_number' ||
    typeof input.permit_number !== 'string' ||
    !numberPattern.test(input.permit_number)
  )
    throw Error('Expected unmodified permit list row')
  const week = reportFor(input.issued)
  const response = await load(tools, week)
  select(extract(response.body), week, input.permit_number, input.issued)
  await tools.capture.save('permit-' + input.issued + '-' + input.permit_number.toLowerCase(), response)
}
