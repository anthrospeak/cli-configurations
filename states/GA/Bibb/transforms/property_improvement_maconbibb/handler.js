// Monthly Macon-Bibb building permit reports, printed from the assessor spreadsheet.
const reports = {
  '2026-09': '2026/10/September-2026.pdf',
  '2026-10': '2026/11/assessor-report_october-2026.pdf',
  '2026-11': '2026/12/November-2026.pdf',
}
function reportURL(month) {
  if (!reports[month]) throw Error('No verified Macon-Bibb report for ' + month)
  return 'https://www.maconbibb.us/wp-content/uploads/' + reports[month]
}
// Bounded DEFLATE decoder for the PDF page streams in the standalone CLI runtime.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32)
    throw Error('Unexpected PDF compression')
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
        for (let i = 0; i < n; i++)
          reversed = (reversed << 1) | ((code >> i) & 1)
        for (let i = reversed; i < table.length; i += 1 << n)
          table[i] = (symbol << 5) | n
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
      if ((size ^ read(16)) !== 65535 || length + size > output.length)
        throw Error('Bad stored block')
      for (let i = 0; i < size; i++) output[length++] = read(8)
      continue
    }
    let literal, distance
    if (kind === 1) {
      literal = decoder(
        Array.from({ length: 288 }, (_, i) =>
          i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8,
        ),
      )
      distance = decoder(Array(32).fill(5))
    } else if (kind === 2) {
      const nl = read(5) + 257,
        nd = read(5) + 1,
        nc = read(4) + 4
      const order = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
      ]
      const widths = Array(19).fill(0)
      for (let i = 0; i < nc; i++) widths[order[i]] = read(3)
      const next = decoder(widths),
        lengths = []
      while (lengths.length < nl + nd) {
        const symbol = next()
        if (symbol < 16) lengths.push(symbol)
        else {
          const n =
            symbol === 16
              ? 3 + read(2)
              : symbol === 17
                ? 3 + read(3)
                : 11 + read(7)
          for (let i = 0; i < n; i++)
            lengths.push(symbol === 16 ? lengths.at(-1) : 0)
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
      const size =
        l < 8
          ? l + 3
          : l === 28
            ? 258
            : 3 + ((4 + (l & 3)) << shift) + read(shift)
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

function iso(value) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(value)
  const day = m && [m[3], m[1], m[2]].join('-')
  if (!validDate(day)) throw Error('Invalid report date')
  return day
}
// The report uses a single embedded Identity-H font. Apply its widths and
// kerning so that adjacent columns inside a single text object stay distinct.
function sheets(bytes) {
  if (bytes.length > 3000000) throw Error('Oversized report')
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  if (
    !pdf.startsWith('%PDF-') ||
    !pdf.trimEnd().endsWith('%%EOF') ||
    !pdf.includes('/Encoding /Identity-H')
  )
    throw Error('Unsupported report format')
  const ref = /\/W (\d+) 0 R/.exec(pdf)?.[1]
  const widths = pdf
    .split('\n' + ref + ' 0 obj\n[ ')[1]
    ?.split(' ]')[0]
    .split(/\s+/)
    .map(Number)
  if (!widths?.length || widths.length % 3)
    throw Error('Missing report font metrics')
  const width = new Map()
  for (let i = 0; i < widths.length; i += 3) {
    if (widths[i] !== widths[i + 1] || !(widths[i + 2] > 0))
      throw Error('Invalid font width')
    width.set(widths[i], widths[i + 2])
  }
  const streams = new Map()
  for (const match of pdf.matchAll(
    /\b(\d+) 0 obj\s*<<\s*\/Filter \/FlateDecode\s*\/Length (\d+)\s*>>\s*stream\r?\n/g,
  )) {
    const i = match.index + match[0].length
    if (streams.has(match[1])) throw Error('Duplicate page stream')
    streams.set(match[1], bytes.subarray(i, i + Number(match[2])))
  }
  const pages = [],
    seen = new Set()
  for (const match of pdf.matchAll(/\/Contents \[ (\d+) 0 R \]/g)) {
    const stream = streams.get(match[1])
    if (!stream || seen.has(match[1])) throw Error('Missing or repeated page')
    seen.add(match[1])
    const body = Buffer.from(inflate(stream)).toString()
    const cells = []
    for (const block of body.matchAll(/\bBT\s+([\s\S]*?)\s+ET\b/g)) {
      const line =
        /\/F1 ([\d.]+) Tf\s+1 0 0.000000 -1 ([\d.]+) ([\d.]+) Tm\s*\[((?:<[0-9A-Fa-f]{4}>|[-\d.]+)+)\] TJ$/.exec(
          block[1],
        )
      if (!line) throw Error('Unexpected report text format')
      const size = Number(line[1]),
        y = Number(line[3])
      let x = Number(line[2]),
        start = x,
        text = ''
      function flush() {
        if (text.trim()) cells.push({ x: start, y, text: text.trim() })
        text = ''
        start = x
      }
      for (const token of line[4].matchAll(/<([\da-fA-F]{4})>|(-?[\d.]+)/g)) {
        if (token[1]) {
          const glyph = parseInt(token[1], 16)
          if (!width.has(glyph)) throw Error('Missing glyph width')
          text +=
            glyph >= 3 && glyph <= 97 ? String.fromCharCode(glyph + 29) : '�'
          x += (width.get(glyph) * size) / 1000
        } else {
          x -= (Number(token[2]) * size) / 1000
          if (Number(token[2]) < -140) flush()
        }
      }
      flush()
    }
    if (!cells.length) throw Error('Empty permit page')
    pages.push(cells)
  }
  if (
    !pages.length ||
    pages.length > 60 ||
    pages.length !== (pdf.match(/\/Type \/Page\b/g) || []).length
  )
    throw Error('Incomplete report')
  return pages
}
const permitPattern = /^\d{2}MBC-[A-Z]{2,3}\d{5}$/
function extract(bytes, month) {
  const pages = sheets(bytes)
  const headings = [
    'Permit Type',
    'Permit Number',
    'Issued Date',
    'Valuation',
    'Address',
    'Owner Name',
    'Primary Contractor',
    'Notes',
  ]
  const columns = headings.map(
    (label) =>
      pages[0].find(
        (c) =>
          (c.text === label ||
            (label === 'Primary Contractor' &&
              c.text === 'Primary Contractor Company Name')) &&
          c.y < 20,
      )?.x,
  )
  if (columns.some((x, i) => !x || (i && columns[i - 1] >= x)))
    throw Error('Missing report columns')
  const records = [],
    seen = new Set()
  for (const [page, cells] of pages.entries()) {
    const body = page ? cells : cells.filter((c) => c.y > 25)
    for (const c of body) {
      c.column = columns.findLastIndex((x) => c.x >= x - 3)
      if (
        c.column < 0 ||
        (c.column !== 3 && Math.abs(columns[c.column] - c.x) > 7)
      )
        throw Error('Unexpected cell position')
    }
    const ids = body.filter((c) => c.column === 1)
    if (ids.length !== body.filter((c) => c.column === 2).length || !ids.length)
      throw Error('Unpaired permit dates')
    for (const [i, c] of ids.entries()) {
      const row = body.filter(
        (cell) => cell.y >= c.y - 1 && cell.y < (ids[i + 1]?.y ?? Infinity) - 1,
      )
      if (!i && body.some((cell) => cell.y < c.y - 1))
        throw Error('Unassigned report cells')
      const value = (col) =>
        row
          .filter((cell) => cell.column === col)
          .sort((a, b) => a.y - b.y)
          .map((cell) => cell.text)
          .join(' ')
          .replace(/\s+/g, ' ')
      const number = value(1),
        issued = iso(value(2))
      if (
        !permitPattern.test(number) ||
        !issued.startsWith(month + '-') ||
        seen.has(number)
      )
        throw Error('Unexpected or duplicate permit ' + number)
      seen.add(number)
      records.push({
        page: page + 1,
        number,
        issued,
        type: value(0),
        address: value(4),
        contractor: value(6),
        notes: value(7),
      })
    }
  }
  return records
}
const suffixes =
  'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(
    ' ',
  )
const expanded = {
  TERR: 'Ter',
  OVERPASS: 'Opas',
  TERRACE: 'Ter',
  ROAD: 'Rd',
  DRIVE: 'Dr',
  WAY: 'Way',
  TRAIL: 'Trl',
  STREET: 'St',
  COURT: 'Ct',
  LANE: 'Ln',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  PARKWAY: 'Pkwy',
  BOULEVARD: 'Blvd',
  PLACE: 'Pl',
  HIGHWAY: 'Hwy',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
}
const suffix = (s) => expanded[s] || suffixes.find((x) => x.toUpperCase() === s)
const placeholder =
  /\b(UNKNOWN|UNK|UNKN|TBD|TBA|NULL|NONE|N A|NA|UNNAMED|NO NAME|NONAME|NO STREET|NO ADDRESS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNASSIGNED|PENDING|UNAVAILABLE|UNADDRESSED|UNDEFINED|UNDETERMINED|X+|T\.B\.D|N\.A|UNLISTED|NOT APPLICABLE|NOT KNOWN|NOT PROVIDED|UNKNOWN STREET|UNDEVELOPED|ADDRESS PENDING)\b/

function site(row) {
  let line = row.address.toUpperCase().replace(/- (\d{4})$/, '-$1')
  const secondary =
    / (BLDG|BUILDING|LOT) ([A-Z0-9-]+)(?: (APT|UNIT|SUITE|STE) ([A-Z0-9-]+))?(?=, [A-Z][A-Z '-]+, GA )/.exec(
      line,
    )
  if (secondary) line = line.replace(secondary[0], '')
  const m =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 '.-]+?)(?:,? (?:APT|STE|SUITE|UNIT|#) #?([A-Z0-9][A-Z0-9-]*))?, ([A-Z][A-Z '-]+), GA (3\d{4})(?:-(\d{4}))?$/.exec(
      line,
    )
  if (
    !m ||
    placeholder.test(row.address.toUpperCase()) ||
    /\b(?:AKA|LOT|UNIT|SUITE|APT|STE|BLDG|MULTIPLE|VARIOUS|BLOCK|REDACTED|PO BOX|BOX|PRIVATE ADDRESS)\b/.test(
      m[2],
    ) ||
    /^0+$/.test(m[3]) ||
    /\bPARCEL NO\b/i.test(row.notes)
  )
    throw invalidSourceRecord;
  const parts = m[2].split(' '),
    dir = /^(?:[NSEW]|[NS][EW])$/
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const type = parts.length > 1 ? suffix(parts.pop().replace(/\.$/, '')) : null
  if (
    (!type && !/^(?:BROADWAY|BOULEVARD)$/.test(m[2])) ||
    !/[A-Z]/.test(parts.join(' '))
  )
    throw Error('Ambiguous street or trailing unit')
  if (
    secondary &&
    (m[3] ||
      !/^[A-Z0-9][A-Z0-9-]*$/.test(secondary[2]) ||
      secondary[2].match(/^0+$/) ||
      secondary[4]?.match(/^(?:0+|-)/))
  )
    throw Error('Invalid building or lot')
  const unit = secondary ? secondary[0].trim() : m[3] || null
  for (const match of row.notes
    .toUpperCase()
    .matchAll(
      /\b(?:UNIT|SUITE|APT)\s*#\s*([A-Z0-9-]+)\b|\b(?:APT|SUITE|UNIT)\s+([A-Z]?\d+[A-Z]?)\b/g,
    )) {
    if ((match[1] || match[2]) !== (secondary?.[4] || unit))
      throw invalidSourceRecord;
  }
  return {
    street_number: m[1],
    street_name: parts.join(' '),
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: m[4],
    state_code: 'GA',
    postal_code: m[5],
    plus_four_postal_code: m[6] || null,
    county_name: 'Bibb',
    country_code: 'US',
    route_number: null,
  }
}
function classify(type) {
  if (/^(Commercial|Residential) Addition$/.test(type))
    return 'BuildingAddition'
  if (
    /^(Commercial|Residential) Electrical Permit$|^Low Voltage (Commercial|Residential)$/.test(
      type,
    )
  )
    return 'Electrical'
  if (/^(Commercial|Residential) Mechanical Permit$/.test(type))
    return 'MechanicalHVAC'
  if (/^(Commercial|Residential) Plumbing Permit$/.test(type)) return 'Plumbing'
  if (/^(Commercial|Residential) Reroof$/.test(type)) return 'Roofing'
  if (
    /^Fire (Alarm|Extinguishing System|Main|Protection|Sprinkler)$/.test(type)
  )
    return 'FireProtectionSystem'
  if (type === 'Manufactured / Mobile Home') return 'MobileHomeRV'
  if (type === 'Window Replacement') return 'ExteriorOpeningsAndFinishes'
  if (type === 'Demolition') return 'Demolition'
  if (type === 'Pool - Residential') return 'PoolSpaInstallation'
  if (
    /^(New (Single|Two) Family Dwelling|Accessory Building - Residential|Residential Remodel|Detached Garage)$/.test(
      type,
    )
  )
    return 'ResidentialConstruction'
  if (
    /^(New Commercial Building|Accessory Building - Commercial|Commercial (Structure|Shell|Remodel|retaining wall|Racking \/ Store Fixtures))$/.test(
      type,
    )
  )
    return 'CommercialConstruction'
  if (/^Communication Tower - (New|Upgrade)$/.test(type))
    return 'GeneralBuilding'
  if (type === 'Sign Permit') return null
  throw Error('Unsupported permit type')
}
function action(row) {
  if (row.type === 'Demolition') return 'Remove'
  if (/ Addition$/.test(row.type)) return 'Addition'
  if (/ Remodel$| - Upgrade$/.test(row.type)) return 'Alteration'
  if (/^New | - New$/.test(row.type)) return 'New'
  if (/ Reroof$| Replacement$/.test(row.type)) return 'Replacement'
  if (
    /^(?:REPLACE(?:MENT)?\b|REPLACING\b|REMOVE AND REPLACE\b|CHANGE[- ]?OUT\b)/i.test(
      row.notes,
    )
  )
    return 'Replacement'
  if (/^NEW (?:BUILD|CONSTRUCTION|POOL|INSTALLATION)\b/i.test(row.notes))
    return 'New'
  if (/^SWAPPING .* FOR NEW /i.test(row.notes)) return 'Replacement'
  if (/^CONVERSION OF /i.test(row.notes)) return 'Alteration'
  if (row.type === 'Residential Electrical Permit' &&
      /^Electrical (?:panel and )?service upgrade to [0-9]+ amps?\b/i.test(row.notes))
    return 'Alteration'
  if (/^REPAIR\b/i.test(row.notes)) return 'Repair'
  return null
}
function mapped(row) {
  const address = site(row),
    kind = classify(row.type)
  const owner = /^HOMEOWNER IS CONTRACTOR$/i.test(row.contractor)
  const company =
    !owner &&
    !row.contractor.includes('�') &&
    /\b(?:LLC|INC|LLP|LTD|CORP|CO|COMPANY|SERVICES|CONSTRUCTION|BUILDERS|CONTRACTING|ELECTRIC|ELECTRICAL|ROOFING|HEATING|PLUMBING|POOLS|HVAC|MECHANICAL|SYSTEMS|CLEANING & RESTORATION|DBA)\b/i.test(
      row.contractor,
    )
      ? row.contractor
      : null
  const permit = {
    permit_number: row.number,
    permit_issue_date: row.issued,
    improvement_type: kind,
    improvement_status: 'Permitted',
    improvement_action: action(row),
    completion_date: null,
    contractor_type: null,
  }
  if (owner) permit.is_owner_builder = true
  return { permit, address, company }
}
function select(records, number, issued) {
  const row = records.find((r) => r.number === number)
  if (!row || row.issued !== issued)
    throw invalidSourceRecord;
  return { ...mapped(row), page: row.page }
}
async function mapPreparedRecord({
  input,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const [capture, ...extra] = input.captures.captures
  const day = /^issued-(\d{4}-\d\d-\d\d)$/.exec(capture?.name)?.[1]
  const number = input.captures.request_identifier
  if (
    extra.length ||
    !validDate(day) ||
    !permitPattern.test(number) ||
    capture.request?.method !== 'GET' ||
    capture.request.url !== reportURL(day.slice(0, 7)) ||
    Object.keys(capture.request.multiValueQueryString ?? {}).length
  )
    throw invalidSourceRecord;
  const records = extract(readCaptureBytes(capture.name), day.slice(0, 7))
  const { permit, address, company, page } = select(records, number, day)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = 'source_http_request'
  await writeJson(source, capture.request)
  if (input.capture_documents)
    await link(
      'source_http_request_has_source_document',
      source,
      input.capture_documents[capture.name],
    )
  async function emit(name, data) {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, source)
  }
  const improvement = 'property_improvement'
  await emit(improvement, permit)
  await emit('normalized_address', address)
  await link(
    'property_improvement_has_address',
    improvement,
    'normalized_address',
  )
  if (company) {
    await emit('company', { name: company, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', improvement, 'company')
  }
  await emit('file', {
    name:
      'Macon-Bibb County permit report ' + day.slice(0, 7) + ', page ' + page,
    original_url: capture.request.url,
    file_format: 'pdf',
    document_type: 'BuildingPermit',
  })
  await link('property_improvement_has_file', improvement, 'file')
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
