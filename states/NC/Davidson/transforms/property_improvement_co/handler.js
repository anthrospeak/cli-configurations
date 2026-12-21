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
      literal = tree(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)))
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

// Davidson's PDF exporter centers cells within each column. Some reports
// position a whole row in one TJ array. Read the embedded font metrics and
// text adjustments rather than splitting address and owner names on spaces.
function pages(bytes) {
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete permit PDF')
  const objects = new Map()
  for (const [, id, obj] of pdf.matchAll(/^(\d+) 0 obj\s*\n([\s\S]*?)^endobj/gm)) {
    if (objects.has(id)) throw invalidSourceRecord;
    objects.set(id, obj)
  }
  function stream(id) {
    const o = objects.get(id),
      m = /stream\r?\n/.exec(o),
      len = Number(o.match(/\/Length (\d+)/)?.[1])
    if (!m || !len) throw Error('Missing PDF stream')
    const pos = m.index + m[0].length,
      data = o.slice(pos, pos + len)
    return o.includes('/FlateDecode') ? inflate(Uint8Array.from(data, (c) => c.charCodeAt(0))) : data
  }
  const refs = (s) => [...s.matchAll(/(\d+) 0 R/g)].map((m) => m[1])
  const root = [...objects.values()].find((o) => o.includes('/Type /Pages'))
  const kids = refs(root.match(/\/Kids\s*\[([^\]]+)\]/)[1])
  if (!kids.length || kids.length !== Number(root.match(/\/Count (\d+)/)[1]))
    throw Error('Incomplete page tree')
  return kids.map((id) => {
    const page = objects.get(id)
    const resources = objects.get(page.match(/\/Resources (\d+) 0 R/)[1])
    const fonts = {}
    for (const [, key, ref] of resources
      .match(/\/Font\s*<<([^>]+)>>/)[1]
      .matchAll(/\/(\w+) (\d+) 0 R/g)) {
      const font = objects.get(ref)
      const cmap = stream(font.match(/\/ToUnicode (\d+) 0 R/)[1])
      const widths = objects
        .get(font.match(/\/W (\d+) 0 R/)[1])
        .match(/\d+/g)
        .map(Number)
      const chars = {},
        advance = {}
      for (const [, src, dest] of cmap
        .match(/beginbfchar([\s\S]*?)endbfchar/)[1]
        .matchAll(/<([a-f\d]{4})>\s*<([a-f\d]{4})>/gi))
        chars[parseInt(src, 16)] = String.fromCharCode(parseInt(dest, 16))
      for (let i = 0; i < widths.length; i += 3)
        for (let k = widths[i]; k <= widths[i + 1]; k++) advance[k] = widths[i + 2]
      fonts[key] = { chars, advance }
    }
    const content = refs(page.match(/\/Contents\s*\[([^\]]+)\]/)[1])
      .map(stream)
      .join('\n')
    const rows = []
    for (const [, block] of content.matchAll(/\bBT\s+([\s\S]*?)\s+ET\b/g)) {
      const [, key, size] = block.match(/\/(F\d+) ([\d.]+) Tf/)
      const [, xs, ys] = block.match(/-1 ([.\d]+) ([.\d]+) Tm/)
      const { chars, advance } = fonts[key]
      let x = +xs,
        start = x,
        text = ''
      function flush() {
        if (!text.trim()) return
        if (!rows.length || Math.abs(rows.at(-1).y - Number(ys)) > 1.1)
          rows.push({ y: Number(ys), cells: [] })
        rows.at(-1).cells.push({ x: (start + x) / 2, v: text.trim() })
        text = ''
      }
      const array = block.match(/\[([^\]]*)\]\s*TJ/)[1]
      for (const [, code, dist] of array.matchAll(/<([\da-f]{4})>|(-?[\d.]+)/gi)) {
        if (code) {
          const g = parseInt(code, 16)
          if (!chars[g] || !advance[g]) throw Error('Unsupported PDF character')
          if (!text) start = x
          text += chars[g]
          x += (advance[g] * size) / 1000
        } else {
          if (+dist < -300) flush()
          x -= (Number(dist) * size) / 1000
        }
      }
      flush()
    }
    return rows
  })
}

const origin = 'https://www.co.davidson.nc.us'
const index = '/863/Permits-Issued-Monthly-Report'
const months =
  'January February March April May June July August September October November December'.split(' ')
const kinds = ['Residential', 'Commercial']
function period(path) {
  const match = /^\/DocumentCenter\/View\/\d+\/([a-zA-Z0-9-]+)$/.exec(path)
  if (!match) return
  const [a, b] = match[1].split('---')
  const category = kinds.includes(a) ? a : b
  const [month, year] = (category === a ? b : a)?.split('-') || []
  if (!kinds.includes(category) || !months.includes(month) || !/^20\d\d$/.test(year)) return
  if (![category + '---' + month + '-' + year, month + '-' + year + '---' + category].includes(match[1]))
    return
  return { category, month: year + '-' + String(months.indexOf(month) + 1).padStart(2, '0') }
}
function date(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw invalidSourceRecord;
  return value
}
function report(bytes, path) {
  const { category, month } = period(path)
  const rows = pages(bytes).flat()
  const headers = rows.shift().cells
  const res = category === 'Residential'
  const labels = res
    ? [
        'Record #',
        'Completion Date',
        'Applicant Name',
        'Full Address',
        'Mbl',
        'Owner Name',
        'Contractor Company Name',
        'Type of Structure',
        'Total Building Valuation',
        'Total Construction Cost',
      ]
    : [
        'Record #',
        'Completion Date',
        'Mbl',
        'Location',
        'Owner Name',
        'Company Name as Appears on License',
        'Building Type',
        'Total Project Value',
        'Total Building Valuation',
      ]
  if (!rows.length || headers.map((c) => c.v).join('|') !== labels.join('|'))
    throw invalidSourceRecord;
  const ids = new Set()
  return rows.map(({ cells }) => {
    const row = {}
    for (const { x, v } of cells) {
      const col = headers.filter((h) => Math.abs(x - h.x) < 5)
      if (col.length !== 1 || row[col[0].v]) throw invalidSourceRecord;
      row[col[0].v] = v
    }
    const number = row['Record #']
    const m = /^(\d{1,2})\/(\d{1,2})\/(20\d\d)$/.exec(row['Completion Date'])
    if (!m || !/^B-\d\d-\d+$/.test(number) || ids.has(number)) throw Error('Missing or ambiguous permit')
    ids.add(number)
    const day = date(m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'))
    if (!day.startsWith(month)) throw Error('Report month and date disagree')
    return {
      request_identifier: number,
      date: day,
      category,
      address: row['Full Address'] || row.Location,
      parcel: row.Mbl,
      work: row['Type of Structure'] || row['Building Type'] || '',
      contractor: row['Contractor Company Name'] || row['Company Name as Appears on License'],
    }
  })
}

function situs(raw) {
  const line = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
  const m =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 '-]+?)(?:, (?:UNIT |STE |SUITE |APT |#)([A-Z0-9-]+))?, ([A-Z][A-Z '-]+?),? NC (2[78]\d{3})(?:-(\d{4}))?$/.exec(
      line,
    )
  if (
    !m ||
    /\b(?:UNKNOWN|UNNAMED|UNAVAILABLE|NONE|NULL|NO ADDRESS|NO SITUS|TBD|TBA|UNASSIGNED|NA|VACANT|PO BOX|P O BOX|PENDING|AND|OR|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|UNK|TEST)\b/.test(
      line,
    ) ||
    /^0+$/.test(m[3] || '')
  )
    throw invalidSourceRecord;
  const parts = m[2].split(' ')
  const dirs = {
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
    N: 'N',
    S: 'S',
    E: 'E',
    W: 'W',
    NE: 'NE',
    NW: 'NW',
    SE: 'SE',
    SW: 'SW',
  }
  const pre = parts.length > 2 && dirs[parts[0]] ? dirs[parts.shift()] : null
  const post = dirs[parts.at(-1)] ? dirs[parts.pop()] : null
  const suffixes = {
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    AVENUE: 'Ave',
    COURT: 'Ct',
    LANE: 'Ln',
    CIRCLE: 'Cir',
    BOULEVARD: 'Blvd',
    PLACE: 'Pl',
    WAY: 'Way',
    TRAIL: 'Trl',
    RUN: 'Run',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    LOOP: 'Loop',
    LANDING: 'Lndg',
    POINT: 'Pt',
    PATH: 'Path',
    RIDGE: 'Rdg',
    TRACE: 'Trce',
    COVE: 'Cv',
    HIGHWAY: 'Hwy',
    WALK: 'Walk',
  }
  const route = /^(?:UNITED STATES|NORTH CAROLINA) HIGHWAY (\d+)$/.exec(parts.join(' '))
  if (route) parts.pop()
  const last = parts.pop(),
    suffix = suffixes[last] || Object.values(suffixes).find((s) => s.toUpperCase() === last)
  const name = parts.join(' ')
  if (!suffix || !/[A-Z]/.test(name) || /\b(?:UNIT|LOT|BLDG|SUITE|STE|APT)\b/.test(name + ' ' + m[4]))
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: route?.[1] || null,
    city_name: m[4],
    county_name: 'Davidson',
    state_code: 'NC',
    country_code: 'US',
    postal_code: m[5],
    plus_four_postal_code: m[6] || null,
  }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [cap] = input.captures.captures,
    req = cap?.request
  const path = req?.url?.slice(origin.length)
  if (
    input.captures.captures.length !== 1 ||
    cap.name !== 'report' ||
    req.method !== 'GET' ||
    !req.url.startsWith(origin) ||
    !period(path) ||
    Object.keys(req.multiValueQueryString || {}).length
  )
    throw invalidSourceRecord;
  const item = report(readCaptureBytes('report'), path).find(
    (v) => v.request_identifier === input.captures.request_identifier,
  )
  if (!item) throw Error('Permit not found')
  const { request_identifier: number, category, date, work, contractor, parcel } = item
  const site = situs(item.address)
  let i = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++i })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.report,
  )
  async function put(type, fields) {
    await writeJson(type, fields)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await put('normalized_address', site)
  // These are issued-permit reports. The workflow Completion Date is neither
  // a labeled issue date nor proof of completed construction. Keep it in the citation.
  const kind = /^(?:Pool|Hot Tub|Spa)$/i.test(work)
    ? 'PoolSpaInstallation'
    : /manufactured home/i.test(work)
      ? 'MobileHomeRV'
      : category + 'Construction'
  const action = /^New /i.test(work)
    ? 'New'
    : /Repair/i.test(work)
      ? 'Repair'
      : /^Addition$/i.test(work)
        ? 'Addition'
        : /^Renovation$/i.test(work)
          ? 'Alteration'
          : null
  await put('property_improvement', {
    permit_number: number,
    improvement_status: 'Permitted',
    improvement_type: kind,
    improvement_action: action,
    contractor_type: null,
    completion_date: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await put('file', {
    original_url: req.url,
    file_format: 'pdf',
    name:
      'Davidson County ' +
      category +
      ' permit ' +
      number +
      ' ' +
      work +
      ' (report completion date ' +
      date +
      ')',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // The spreadsheet export sometimes loses a leading zero on numeric MBLs.
  // Do not repair them from other records or use a shortened identifier.
  if (/^(?!0+$)\d{5}[A-Z0-9]{8,11}$/.test(parcel)) {
    await put('parcel', { parcel_identifier: parcel })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  if (
    contractor &&
    /\b(?:L\.?L\.?C|INC|LTD|COMPANY|CORP|CORPORATION|LLP|CONSTRUCTION|BUILDERS|ELECTRIC)\.?$/i.test(
      contractor,
    ) &&
    !/\b(?:DBA|T\/A)\b|;|\//i.test(contractor)
  ) {
    await put('company', { name: contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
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
