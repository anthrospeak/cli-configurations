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

// City of Sanford, Lee County and Broadway. ArchiveCenter Monthly Permit Reports.
const archive = {
  '2026-01': 735,
  '2026-02': 737,
  '2026-03': 738,
  '2026-04': 741,
  '2026-07': 749,
  '2026-08': 747,
  '2026-09': 748,
  '2026-10': 750,
  '2026-11': 751,
}
function report(month) {
  if (!archive[month]) throw Error('No verified issue report for ' + month)
  return 'https://www.sanfordnc.net/ArchiveCenter/ViewFile/Item/' + archive[month]
}
function iso(s) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(s)
  if (!m || !validDate(m[3] + '-' + m[1] + '-' + m[2])) throw Error('Invalid date ' + s)
  return m[3] + '-' + m[1] + '-' + m[2]
}
function extract(bytes, month) {
  if (bytes.length > 3000000) throw Error('Unexpected report size')
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096) pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Expected PDF')
  const cells = [],
    headings = new Set(),
    footers = []
  const streams =
    /<<\s*(?:\/Filter(\[?)\/FlateDecode\]?\/Length (\d+)|\/Length (\d+)\s*\/Filter\s*\[\s*\/FlateDecode\s*\])\s*>>\s*stream\s*?\r?\n/g
  let m, alternate
  while ((m = streams.exec(pdf))) {
    const offset = streams.lastIndex
    streams.lastIndex += Number(m[2] || m[3])
    const data = inflate(bytes.subarray(offset, streams.lastIndex))
    let text = ''
    for (let i = 0; i < data.length; i += 4096)
      text += String.fromCharCode(...data.subarray(i, i + 4096))
    if (!text.includes(' Tj') || !text.includes('PERMITS ISSUED BY')) continue
    const alt = text.includes(' Tm')
    alternate ??= alt
    if (alternate !== alt) throw Error('Inconsistent PDF encodings')
    let x = 0,
      y = 0
    for (const op of text.matchAll(/(-?[\d.]+) (-?[\d.]+) (Tm|Td)\b|\(((?:\\.|[^\\()])*)\) Tj/g)) {
      if (op[3]) {
        if (op[3] === 'Tm') {
          x = 0
          y = 0
        }
        if (!alt) {
          x = 0
          y = 0
        }
        x += Number(op[1])
        y += Number(op[2])
        continue
      }
      const v = op[4].replace(/\\([()\\])/g, '$1').trim()
      if (!v) continue
      if (/^PERMITS ISSUED BY /.test(v)) headings.add(v)
      if (/^Page \d+ of \d+$/.test(v)) footers.push(v)
      cells.push({ x: alt ? Math.round(x) : Math.floor(x), y: Math.round(y), v })
    }
  }
  const last = new Date(Date.parse(month + '-01') + 31 * 86400000)
  last.setUTCDate(0)
  const r = month.slice(5),
    yr = month.slice(0, 4)
  const byDistrict = [...headings][0]?.includes('BY DISTRICT')
  const cover = Number(alternate && !byDistrict)
  const expected =
    'PERMITS ISSUED BY ' +
    (byDistrict ? 'DISTRICT' : 'TYPE') +
    ' (' +
    r +
    '/01/' +
    yr +
    ' TO ' +
    r +
    '/' +
    last.getUTCDate() +
    '/' +
    yr +
    ')'
  const total = cells.filter((c) => c.v.startsWith('GRAND TOTAL OF PERMITS'))
  if (
    headings.size !== 1 ||
    !headings.has(expected) ||
    !cells.some((c) => /^City of Sanford\/Lee County\/Broadway$/i.test(c.v)) ||
    total.length !== 1 ||
    footers.length + cover !== (pdf.match(/\/Type\s*\/Page\b/g) || []).length ||
    footers.some((s, i) => s !== 'Page ' + (i + 1 + cover) + ' of ' + (footers.length + cover))
  )
    throw invalidSourceRecord;
  const count = Number(total[0].v.split(':')[1].trim() || cells[cells.indexOf(total[0]) + 1].v)
  const ids = []
  for (const [i, c] of cells.entries())
    if (c.x === (alternate ? 18 : 20) && /^[A-Z]+-\d+-\d{4}\*?$/.test(c.v)) ids.push(i)
  if (!count || ids.length !== count)
    throw Error('Incomplete permit report ' + ids.length + ' of ' + count)
  const seen = new Set()
  return ids.map((i, index) => {
    const permit_number = cells[i].v.replace(/\*$/, '')
    if (seen.has(permit_number)) throw Error('Duplicate permit number')
    seen.add(permit_number)
    // In the newer exporter the issue date is in the second line, after the ID.
    // The first line precedes the ID in stream order. The October export prints the ID first.
    const section = cells.slice(i + 1, ids[index + 1] || cells.length)
    const top = alternate
      ? cells.slice(Math.max(0, i - 22), i).filter((c) => Math.abs(c.y - cells[i].y) <= 12)
      : section.slice(
          0,
          section.findIndex((c) => c.v === 'Permit #' || (c.x === 114 && /^\d\d\//.test(c.v))),
        )
    const dates = (x) =>
      section.filter((c) => c.x === x && /^\d\d\/\d\d\/\d{4}$/.test(c.v)).map((c) => iso(c.v))
    const one = (a, k) => {
      if (a.length !== 1) throw Error('Unclear ' + k + ' ' + permit_number)
      return a[0]
    }
    const issued = one(dates(alternate ? 198 : 195), 'issued')
    if (issued.slice(0, 7) !== month || (!alternate && one(dates(363).slice(0, 1), 'issue') !== issued))
      throw Error('Conflicting issue date')
    const field = (x) =>
      top
        .filter((c) => c.x === x)
        .map((c) => c.v)
        .join(' ')
    const work = field(alternate ? 198 : 195),
      status = field(286)
    const address = field(alternate ? 354 : 435),
      pin = field(alternate ? 690 : 697)
    const applied = dates(alternate ? 108 : 114),
      finaled = dates(alternate ? 438 : 435)
    const fee = section
      .filter((c) => c.x === (alternate ? 354 : 363) && c.v.startsWith('$'))
      .map((c) => c.v)
    const note = section.findIndex((c) => /^Description:/.test(c.v))
    const description =
      note < 0 ? '' : section[note].v.replace(/^Description:\s*/, '') || section[note + 1]?.v || ''
    return {
      permit_number,
      issued,
      address,
      pin,
      work,
      status,
      applied,
      finaled,
      fee,
      description,
      hold: cells[i].v.endsWith('*'),
    }
  })
}

const invalid =
  /\b(?:NO ADDRESS|NO NAME|NO STREET|UNKNOWN|UNASSIGNED|UNNAMED|TBD|VACANT|MISSING|TEST|VARIOUS|UNDEFINED|NONE|NULL|N A|NA|UNK|MULTIPLE|ADDRESS|NOT ASSIGNED|P O BOX|PO BOX|AND|OR|UNAVAILABLE|REDACTED|X+)\b/i
function address(line, unit) {
  const match =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z][A-Z '.-]+?)(?: (?:#|APT |UNIT |STE |SUITE )([A-Z0-9-]+))?$/.exec(line)
  if (
    !match ||
    /^99999/.test(match[1]) ||
    invalid.test(line) ||
    invalid.test(unit) ||
    (unit && match[3] && unit !== match[3])
  )
    throw invalidSourceRecord;
  unit = unit || match[3] || ''
  if (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) throw invalidSourceRecord;
  const parts = match[2].split(' ')
  const dir = (x) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(parts.at(-1)) ? parts.pop() : null
  const suffix =
    'St Way Pl Dr Cir Ln Ct Ave Pkwy Rd Blvd Trl Hwy Ter Trce Run Bnd Path Loop Walk Pt Cv Sq Xing Rdg Ext Gln Plz Pass Lndg'
      .split(' ')
      .find((x) => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const pre = dir(parts[0]) ? parts.shift() : null
  if (
    !parts.length ||
    parts.some(
      (x) =>
        dir(x) ||
        /^(?:APT|UNIT|STE|SUITE|LOT|BLDG|BUILDING|BOX|DR|LN|RD|CT|AVE|STREET|ROAD|DRIVE|LANE|COURT|CIRCLE)$/.test(
          x,
        ),
    ) ||
    (!suffix && parts.length < 2)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Lee',
    state_code: 'NC',
    street_number: match[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unit || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function permit(row) {
  const { permit_number, issued, pin, address: raw, work, applied, finaled, fee, status, hold } = row
  const kind = permit_number.split('-')[0]
  const statusCode = {
    Issued: hold ? 'OnHold' : 'Permitted',
    Complete: 'Completed',
    'On Hold': 'OnHold',
    'Stop Work Order': 'OnHold',
    Void: 'Cancelled',
    Withdrawn: 'Cancelled',
  }[status]
  let type = {
    BRES: 'ResidentialConstruction',
    BLDC: 'CommercialConstruction',
    MECH: 'MechanicalHVAC',
    ELER: 'Electrical',
    ELEC: 'Electrical',
    PLMC: 'Plumbing',
    PLMR: 'Plumbing',
    POOL: 'PoolSpaInstallation',
    DEMO: 'Demolition',
    SIGN: 'GeneralBuilding',
  }[kind]
  if (kind === 'FIRE' && /^Fire (Alarm|Suppression)$/.test(work)) type = 'FireProtectionSystem'
  if (
    !type ||
    !statusCode ||
    !work ||
    !applied.length ||
    applied.length > 1 ||
    applied[0] > issued ||
    finaled.length > 1 ||
    finaled[0] < issued ||
    fee.length !== 1 ||
    !/^\$[0-9,]+\.\d{2}$/.test(fee[0])
  )
    throw Error('Non-work permit or ambiguous status, dates or fee')
  if (/^Solar\b/i.test(work)) type = 'Solar'
  if (/^Addition\b/.test(work) && ['BLDC', 'BRES'].includes(kind)) type = 'BuildingAddition'
  if (/^Manufactured Home/.test(work)) type = 'MobileHomeRV'
  let action = null
  if (/\bNew\b/.test(work)) action = 'New'
  else if (/^Addition/.test(work)) action = 'Addition'
  else if (kind === 'DEMO') action = 'Remove'
  else if (/^Repair/i.test(work) || /^REPAIR\b/i.test(row.description)) action = 'Repair'
  else if (/^Alteration|^Renovations/.test(work)) action = 'Alteration'
  else if (/^Mechanical Change|^Replacement/.test(work)) action = 'Replacement'
  const site = /^(.+?), ([A-Z][A-Z '.-]+), NC (2[78]\d{3})(?:-(\d{4}))?$/.exec(
    raw.toUpperCase().replace(/\s+/g, ' '),
  )
  if (!site || invalid.test(site[2]) || /\b(?:UNIT|APT|STE|SUITE)\b/.test(site[2]))
    throw invalidSourceRecord;
  const street = site[1].replace(/, (APT |UNIT |STE |SUITE |#)?([A-Z0-9-]+)$/, ' UNIT $2')
  const addr = address(street, '')
  addr.city_name = site[2]
  addr.postal_code = site[3]
  addr.plus_four_postal_code = site[4] || null
  if (pin && !/^(?!0000-00-0000-00|9999-99-9999-99)\d{4}-\d\d-\d{4}-\d\d$/.test(pin))
    throw invalidSourceRecord;
  return {
    addr,
    pin: pin.replaceAll('-', ''),
    facts: {
      permit_number,
      permit_issue_date: issued,
      application_received_date: applied[0],
      improvement_type: type,
      improvement_status: statusCode,
      improvement_action: action,
      fee: Number(fee[0].slice(1).replaceAll(',', '')),
      contractor_type: null,
      completion_date: null,
      ...(finaled[0] ? { permit_close_date: finaled[0] } : {}),
    },
  }
}
function selected(bytes, number, issued) {
  const found = extract(bytes, issued.slice(0, 7)).filter(
    (r) => r.issued === issued && r.permit_number === number,
  )
  if (found.length !== 1) throw Error('Missing or conflicting permit')
  return permit(found[0])
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [c, extra] = input.captures.captures
  const m = /^permit-(\d{4}-\d\d-\d\d)-([a-z]+-\d+-\d{4})$/.exec(c?.name)
  if (
    extra ||
    !m ||
    !validDate(m[1]) ||
    c.request.method !== 'GET' ||
    c.request.url !== report(m[1].slice(0, 7)) ||
    Object.keys(c.request.multiValueQueryString ?? {}).length
  )
    throw Error('Expected exactly one Sanford issue report')
  const { addr, pin, facts } = selected(readCaptureBytes(c.name), m[2].toUpperCase(), m[1])
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  await writeJson('source_http_request', c.request)
  if (input.capture_documents?.[c.name])
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents[c.name],
    )
  async function entity(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await entity('file', {
    name: 'Sanford, Lee County and Broadway issued permits ' + m[1].slice(0, 7),
    file_format: 'pdf',
    original_url: c.request.url,
  })
  await entity('normalized_address', addr)
  await entity('property_improvement', facts)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (pin) {
    await entity('parcel', { parcel_identifier: pin })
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
