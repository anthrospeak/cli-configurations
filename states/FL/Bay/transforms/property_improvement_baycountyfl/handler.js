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
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(
        0,
        nc,
      ))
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
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
          131, 163, 195, 227, 258,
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

// Bay's monthly PDFs use a flat page tree and position several columns in a
// single TJ run. Follow each page's own resources and glyph advances.
function pages(bytes) {
  const pdf = binary(bytes),
    objects = new Map()
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Missing or incomplete permit report')
  for (const m of pdf.matchAll(/\n(\d+) 0 obj\n([\s\S]*?)\nendobj/g)) {
    if (objects.has(m[1])) throw Error('Revised object in report')
    objects.set(m[1], m[2])
  }
  function object(id) {
    if (!objects.has(id)) throw invalidSourceRecord;
    return objects.get(id)
  }
  const refs = (s) => Array.from(s.matchAll(/(\d+) 0 R/g), (x) => x[1])
  const ref = (s, key) => new RegExp('/' + key + ' (\\d+) 0 R').exec(s)?.[1]
  const tree = [...objects.values()].filter((v) => v.includes('/Type /Pages\n'))
  if (tree.length !== 1) throw Error('Unexpected page tree')
  const leaves = refs(/\/Kids \[([^\]]+)\]/.exec(tree[0])[1])
  if (
    leaves.length !== Number(/\/Count (\d+)/.exec(tree[0])[1]) ||
    !leaves.length ||
    new Set(leaves).size !== leaves.length
  )
    throw Error('Invalid page count')
  const fonts = new Map()
  function font(id) {
    if (fonts.has(id)) return fonts.get(id)
    const f = object(id),
      codes = object(ref(f, 'ToUnicode')),
      widths = object(ref(f, 'W'))
    const table = new Map()
    for (const [, glyph, cp] of codes
      .split('beginbfchar')[1]
      .split('endbfchar')[0]
      .matchAll(/<([\dA-F]{4})> <([\dA-F]{4})>/g)) {
      table.set(parseInt(glyph, 16), { c: String.fromCharCode(parseInt(cp, 16)) })
    }
    for (const [, a, b, w] of widths.matchAll(/(\d+) (\d+) (\d+)/g)) {
      if (a !== b) throw Error('Unknown font widths')
      if (table.has(+a)) table.get(+a).width = +w
    }
    fonts.set(id, table)
    return table
  }
  return leaves.map((id) => {
    const leaf = object(id),
      resources = object(ref(leaf, 'Resources'))
    const streams = refs(/\/Contents \[([^\]]+)\]/.exec(leaf)[1])
    const content = streams
      .map((k) => {
        const raw = object(k)
        if (!raw.includes('/Filter /FlateDecode')) throw Error('Unexpected page compression')
        const start = raw.indexOf('stream\n') + 7
        return inflate(
          Uint8Array.from(raw.slice(start, start + Number(/\/Length (\d+)/.exec(raw)[1])), (c) =>
            c.charCodeAt(0),
          ),
        )
      })
      .join('\n')
    const cells = []
    let count = 0
    for (const m of content.matchAll(
      /\/(F\d+) ([\d.]+) Tf\s+1 0 0\.000000 -1 ([\d.]+) ([\d.]+) Tm\s*\[([^\]]+)\] TJ/g,
    )) {
      const glyphs = font(ref(resources, m[1])),
        scale = +m[2] / 1000,
        y = +m[4]
      let x = +m[3],
        start = x,
        t = ''
      function flush() {
        if (t.trim()) cells.push({ x: start, y, t: t.trim() })
        t = ''
      }
      for (const [, hex, n] of m[5].matchAll(/<([A-F0-9]+)>|(-?\d+\.\d+)/g)) {
        if (hex) {
          if (hex.length % 4) throw Error('Malformed text')
          for (let i = 0; i < hex.length; i += 4) {
            const glyph = glyphs.get(parseInt(hex.slice(i, i + 4), 16))
            if (!glyph?.width) throw Error('Missing character width')
            if (!t) start = x
            t += glyph.c
            x += scale * glyph.width
          }
        } else {
          if (+n < -100) flush()
          x -= scale * Number(n)
        }
      }
      flush()
      count++
    }
    if (!count || count !== content.match(/^BT$/gm)?.length) throw Error('Unsupported report text')
    return cells.sort((a, b) => a.y - b.y || a.x - b.x)
  })
}
const origin = 'https://www.baycountyfl.gov'
const months =
  'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(' ')
const permit = /^PR[A-Z]{2,5}\d{9}$/
function monthOf(path) {
  const m = /^\/DocumentCenter\/View\/[1-9]\d*\/([a-z]+)-(20\d\d)-PERMIT-REPORT$/i.exec(path)
  const month = m && months.indexOf(m[1].toUpperCase()) + 1
  if (month) return m[2] + '-' + String(month).padStart(2, '0')
}
function dateOK(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function iso(raw) {
  const d = raw.replace(/^(\d\d)\/(\d\d)\/(20\d\d)$/, '$3-$1-$2')
  if (!dateOK(d)) throw Error('Unexpected report date ' + raw)
  return d
}
function report(bytes, path) {
  const month = monthOf(path),
    pp = pages(bytes)
  if (!month || !pp[0].some((c) => c.t === 'PERMITS ISSUED BY DATE AND TYPE'))
    throw invalidSourceRecord;
  const rows = [],
    seen = new Map()
  let count = 0
  for (const page of pp) {
    const at = (x, cell) => Math.abs(x - cell.x) < 0.6
    const headers = [
      'Application Date',
      'Building Use',
      'Permit Type',
      'Permit Number',
      'Property Address',
      'Owner Name',
      'Applicant /',
      'date Issued',
      'date Finalled',
      'Permit Status',
    ]
    if (headers.some((s, i) => !page.some((c) => at(154.1 + 51.04 * i, c) && c.t === s)))
      throw Error('Unrecognized permit columns')
    const entries = page.filter((c) => at(154.1, c) && c.t !== 'Application Date')
    if (entries.length !== page.filter((c) => at(307.2, c) && c.t !== 'Permit Number').length)
      throw invalidSourceRecord;
    for (const [i, c] of entries.entries()) {
      const cells = page.filter((v) => v.y >= c.y && v.y < (entries[i + 1]?.y ?? Infinity))
      const field = (x) =>
        cells
          .filter((v) => at(x, v))
          .map((v) => v.t)
          .join(' ')
      const number = field(307.2),
        applied = iso(c.t),
        issued = field(511.4),
        final = field(562.4),
        status = field(613.4)
      if (!permit.test(number) || !applied.startsWith(month) || !field(256.2) || !status)
        throw invalidSourceRecord;
      count++
      // Identical, unissued applications can be repeated. Keep both in the report count.
      const signature = JSON.stringify(cells.map((v) => [v.x, v.t]))
      if (seen.has(number)) {
        if (issued || seen.get(number) !== signature) throw Error('Conflicting permit ' + number)
        continue
      }
      seen.set(number, signature)
      if (!issued) continue
      const issue = iso(issued),
        closed = final ? iso(final) : null
      // Isolate inconsistent records so they cannot be selected or poison unrelated dates.
      if (issue < applied || (closed && closed < issue)) continue
      if (!['Closed', 'Permit(s) Issued'].includes(status)) continue
      if (closed && status !== 'Closed') continue
      rows.push({ number, applied, issue, closed, status, type: field(256.2), site: field(358.2) })
    }
  }
  const totals = pp.at(-1).filter((c) => Math.abs(c.x - 347.2) < 1)
  if (!totals.length || totals.some((c) => Number(c.t) !== count))
    throw Error('Report count does not reconcile')
  return rows
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN)$/.test(m[6] || unit || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (clean(extra) && !unit) ||
    (m[6] && unit && m[6] !== unit)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}
function propertyAddress(value) {
  const m =
    /^([^,]+),\s*(?:(?:UNIT|APT|SUITE|STE)\s*:?\s*#?([A-Z0-9-]+),\s*)?([A-Z '-]+),\s*FL (324\d\d)$/.exec(
      upper(value),
    )
  if (!m) throw Error('Incomplete or ambiguous permit address')
  return { ...address(m[1], m[2] ? 'UNIT ' + m[2] : '', m[3], m[4]), county_name: 'Bay' }
}
function work(type) {
  const key = upper(type)
  const types = {
    ROOF: 'Roofing',
    'COMMERCIAL ROOF': 'Roofing',
    'ONE AND TWO FAMILY DWELLING': 'ResidentialConstruction',
    ELECTRICAL: 'Electrical',
    'COMMERCIAL ELECTRICAL': 'Electrical',
    PLUMBING: 'Plumbing',
    'COMMERCIAL PLUMBING': 'Plumbing',
    'ACCESSORY STRUCTURE': 'GeneralBuilding',
    'ACCESSORY DWELLING UNIT': 'ResidentialConstruction',
    MECHANICAL: 'MechanicalHVAC',
    DEMOLITION: 'Demolition',
    'DEMOLITION - MAGISTRATE ORDERED': 'Demolition',
    'SWIMMING POOL': 'PoolSpaInstallation',
    RENOVATION: 'GeneralBuilding',
    REPAIR: 'GeneralBuilding',
    GENERATOR: 'Electrical',
    GAS: 'GasInstallation',
    'MANUFACTURED HOME': 'MobileHomeRV',
    'DOCK/SEAWALL': 'DockAndShore',
    ADDITION: 'BuildingAddition',
    'COMMERCIAL BUILDING': 'CommercialConstruction',
    SOLAR: 'Solar',
  }
  return {
    improvement_type: types[key] ?? null,
    improvement_action:
      { ADDITION: 'Addition', RENOVATION: 'Alteration', REPAIR: 'Repair' }[key] ??
      (types[key] === 'Demolition' ? 'Remove' : null),
  }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    req = caps[0]?.request
  const path = req?.url?.slice(origin.length)
  if (
    caps.length !== 1 ||
    caps[0].name !== 'report' ||
    req?.method !== 'GET' ||
    input.captures.sourceUrl !== req.url ||
    !req.url.startsWith(origin) ||
    !monthOf(path) ||
    Object.keys(req.multiValueQueryString ?? {}).length
  )
    throw invalidSourceRecord;
  const r = report(await readCaptureBytes('report'), path).find(
    (x) => x.number === input.captures.request_identifier,
  )
  if (!r) throw Error('No unique issued permit')
  const site = propertyAddress(r.site)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value) => {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.report,
  )
  await emit('normalized_address', site)
  // The report combines applicants and contractors. Valuation is not a permit fee,
  // and a finalled permit does not provide an inspection or actual work date.
  await emit('property_improvement', {
    permit_number: r.number,
    application_received_date: r.applied,
    permit_issue_date: r.issue,
    ...work(r.type),
    improvement_status: r.status === 'Closed' ? null : 'Permitted',
    ...(r.closed ? { permit_close_date: r.closed } : {}),
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', {
    name: 'Bay County ' + r.number + ' ' + r.type + ' (' + r.status + ')',
    file_format: 'pdf',
    original_url: req.url,
  })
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
