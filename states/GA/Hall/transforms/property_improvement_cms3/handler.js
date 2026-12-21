// City of Flowery Branch monthly permit statistics, legacy "Permits Issued by Type" format.
const base =
  'https://cms3.revize.com/revize/flowerybranch/Documents/Departments/Community%20Development/Monthly%20Permit%20Statistics/'
const months = {
  2021: 'jan feb mar apr may june july aug sept oct nov dec',
  2022: 'jan feb march april may jun july aug sept oct nov dec',
}
function reportURL(month) {
  const [year, n] = month.split('-')
  const prefix = months[year]?.split(' ')[Number(n) - 1]
  if (!prefix) throw Error('Unsupported city report month ' + month)
  return base + year + '/' + prefix + year + 'permit.pdf'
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
// Follow each page's Contents array. Linearized reports may break one text
// object into multiple numbered streams. Do not interpret charts as rows.
function pages(bytes) {
  if (bytes.length > 4000000) throw Error('Unexpected city report size')
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Invalid permit PDF')
  const streams = new Map()
  const pattern =
    /\b(\d+) 0 obj\s*<<\/Filter\[?\/FlateDecode\]?\/Length (\d+)>>stream\r?\n/g
  let m
  while ((m = pattern.exec(pdf))) {
    const start = pattern.lastIndex
    pattern.lastIndex += Number(m[2])
    if (streams.has(m[1])) throw Error('Repeated stream')
    streams.set(m[1], bytes.subarray(start, pattern.lastIndex))
  }
  const results = []
  for (const page of pdf.matchAll(/\/Contents\[((?:\d+ 0 R\s*)+)\]/g)) {
    let text = ''
    for (const ref of page[1].matchAll(/(\d+) 0 R/g)) {
      const data = streams.get(ref[1])
      if (!data) throw Error('Missing page stream')
      text += Buffer.from(inflate(data)).toString()
    }
    results.push(text)
  }
  if (
    !results.length ||
    results.length !== (pdf.match(/\/Type\s*\/Page\b/g) || []).length ||
    results.length > 100
  )
    throw Error('Incomplete report pages')
  return results
}
function cells(page) {
  const result = []
  let x, y
  for (const raw of page.split('\n')) {
    const line = raw.trim()
    if (line.endsWith(' Tm'))
      [x, y] = line.split(/\s+/).slice(-3, -1).map(Number)
    if (line.endsWith(' Td')) {
      const [dx, dy] = line.split(/\s+/).map(Number)
      x += dx
      y += dy
    }
    const t = /^\((.*)\) Tj$/.exec(line)
    if (t)
      result.push({
        x: Math.round(x),
        y: -y,
        text: t[1].replace(/\\([()\\])/g, '$1').trim(),
      })
  }
  return result
}
const permitPattern = /^[A-Z]{2,6}-\d{6}-\d{4}$/
function extract(bytes, month) {
  const sheets = pages(bytes),
    records = new Map(),
    conflicts = new Set()
  let count = 0,
    total,
    end
  for (const [index, page] of sheets.entries()) {
    const table = cells(page)
    const title = table.find((c) =>
      c.text.startsWith('PERMITS ISSUED BY TYPE'),
    )?.text
    const dates =
      /^PERMITS ISSUED BY TYPE \((\d\d\/\d\d\/\d{4}) TO (\d\d\/\d\d\/\d{4})\)$/.exec(
        title,
      )
    if (
      !dates ||
      iso(dates[1]) !== month + '-01' ||
      iso(dates[2]).slice(0, 7) !== month ||
      (end && end !== iso(dates[2])) ||
      !table.some(
        (c) => c.text === 'Page ' + (index + 1) + ' of ' + sheets.length,
      ) ||
      (!index && !table.some((c) => c.text === 'FOR CITY OF FLOWERY BRANCH')) ||
      !table.some((c) => c.text === 'Main Address' && c.x === 408) ||
      !table.some((c) => c.text === 'Parcel' && c.x === 690)
    )
      throw invalidSourceRecord;
    end = iso(dates[2])
    const footer = table.findIndex((c) => c.text === 'GRAND TOTAL OF PERMITS:')
    if (footer >= 0) {
      if (total != null) throw Error('Unexpected report footer')
      total = Number(table[footer + 1]?.text)
    }
    for (const [i, c] of table.entries()) {
      if (c.x !== 18 || !permitPattern.test(c.text)) continue
      count++
      // Main row cells precede the permit number in the content stream.
      // The second line contains separately labelled dates.
      const before = table
        .slice(0, i)
        .filter((t) => t.y >= c.y - 1.1 && t.y < c.y + 28)
      const field = (x) =>
        before
          .filter((t) => t.x === x)
          .map((t) => t.text)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
      let after = table.slice(i + 1, i + 7)
      if (after[0]?.y > 580 && sheets[index + 1]) {
        const next = cells(sheets[index + 1])
        const zone = next.findIndex((t) => t.text === 'Zone' && t.x === 108)
        if (zone < 0) throw Error('Unrecognized continuation')
        after = next.slice(zone + 1, zone + 7)
      }
      const date = (x) =>
        after.find((t) => t.x === x && /^\d\d\/\d\d\/\d{4}$/.test(t.text))
      const issued = iso(field(354)),
        application = date(108)
      if (
        issued.slice(0, 7) !== month ||
        issued > end ||
        issued !== iso(date(198)?.text)
      )
        throw invalidSourceRecord;
      const detail = (x) =>
        after.find((t) => t.x === x && t.y === date(198).y && t.text)
      const row = {
        number: c.text,
        issued,
        applied: application ? iso(application.text) : null,
        finaled: detail(438) ? iso(detail(438).text) : null,
        inspection: detail(354) ? iso(detail(354).text) : null,
        type: field(108),
        work: field(198),
        status: field(286),
        site: field(408),
        pin: field(690),
      }
      if (
        records.has(c.text) &&
        JSON.stringify(records.get(c.text)) !== JSON.stringify(row)
      )
        conflicts.add(c.text)
      records.set(c.text, row)
    }
  }
  if (!count || count !== total)
    throw Error('Permit row count mismatch ' + count + ' / ' + total)
  return { records, conflicts, count, end }
}
const types = {
  BLDC: ['Building (Commercial)', 'CommercialConstruction'],
  BLDR: ['Building (Residential)', 'ResidentialConstruction'],
  ELER: ['Electrical (Residential)', 'Electrical'],
  ELEC: ['Electrical (Commercial)', 'Electrical'],
  MECR: ['HVAC (Residential)', 'MechanicalHVAC'],
  MECC: ['HVAC (Commercial)', 'MechanicalHVAC'],
  PLMR: ['Plumbing (Residential)', 'Plumbing'],
  PLMC: ['Plumbing (Commercial)', 'Plumbing'],
  POOLR: ['Pool (Residential)', 'PoolSpaInstallation'],
  POOLC: ['Pool (Commercial)', 'PoolSpaInstallation'],
  ROW: ['Right of Way', 'RightOfWayPermit'],
  DEV: ['Development Permit', 'SiteDevelopment'],
  SIGN: ['Sign', null],
}
function siteAddress(site) {
  // The PDF concatenates the end of the street or lot with the city.
  // A plat lot / pod describes land and is not an apartment identifier.
  const m =
    /^([1-9]\d{0,5}) ([A-Z0-9 .'-]+) (AVE|BLVD|CIR|CT|DR|HWY|LN|PKWY|PL|RD|ST|TRCE|TRL|WAY)(?:, (.+?))?(FLOWERY BRANCH|BUFORD|OAKWOOD), GA (30\d{3})$/.exec(
      site.toUpperCase(),
    )
  if (
    !m ||
    /^9{5,}/.test(m[1]) ||
    !/[A-Z]/.test(m[2]) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|NULL|NA|UNNAMED|NONE|UNK|VACANT|REDACTED|NO ADDRESS|P O BOX|PO BOX|N|S|E|W|NW|NE|SW|SE|UNIT|STE|APT|LOT)\b/.test(
      m[2],
    )
  )
    throw invalidSourceRecord;
  let unit = null
  if (m[4] && !/^LOT \d+[A-Z]?(?: POD [A-Z0-9]+)?$/.test(m[4])) {
    unit = m[4].replace(/^(?:UNIT|APT|STE|SUITE) /, '')
    if (
      !/^(?:BLDG )?[A-Z0-9-]+(?: [A-Z0-9-]+)?$/.test(unit) ||
      !/[\dA-Z]/.test(unit) ||
      /\b(?:LOT|NONE|UNK|NULL|NA|TBD|UNKNOWN|0+|UNIT|APT|STE|SUITE)\b/.test(
        unit,
      )
    )
      throw invalidSourceRecord;
  }
  return {
    street_number: m[1],
    street_name: m[2],
    street_suffix_type: m[3][0] + m[3].slice(1).toLowerCase(),
    street_pre_directional_text: null,
    street_post_directional_text: null,
    unit_identifier: unit,
    city_name: m[5],
    county_name: 'Hall',
    state_code: 'GA',
    postal_code: m[6],
    country_code: 'US',
    plus_four_postal_code: null,
    route_number: null,
  }
}
function selected(report, number, issued) {
  const row = report.records.get(number)
  if (!row || row.issued !== issued || report.conflicts.has(number))
    throw invalidSourceRecord;
  const type = types[number.split('-')[0]]
  if (
    !type ||
    type[0] !== row.type ||
    !['Issued', 'Complete'].includes(row.status)
  )
    throw invalidSourceRecord;
  if (
    row.applied > issued ||
    (row.finaled && (row.finaled < issued || row.status !== 'Complete')) ||
    (row.pin &&
      row.pin !== 'ROW' &&
      !/^[A-Z0-9][A-Z0-9 ]{10,11}[A-Z0-9]$/.test(row.pin))
  )
    throw invalidSourceRecord;
  return { row, address: siteAddress(row.site), kind: type[1] }
}
async function mapPreparedRecord({
  input,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const [capture, extra] = input.captures.captures
  const day = /^issued-(\d{4}-\d\d-\d\d)$/.exec(capture?.name)?.[1]
  const number = input.captures.request_identifier
  if (
    extra ||
    !validDate(day) ||
    !permitPattern.test(number) ||
    capture.request?.method !== 'GET' ||
    decodeURI(capture.request.url) !== decodeURI(reportURL(day.slice(0, 7)))
  )
    throw invalidSourceRecord;
  const report = extract(readCaptureBytes(capture.name), day.slice(0, 7))
  const { row, address, kind } = selected(report, number, day)
  const specific = {
    Demolition: 'Demolition',
    Addition: 'BuildingAddition',
    Fence: 'Fencing',
    'Manufactured Home': 'MobileHomeRV',
  }
  const action = {
    Demolition: 'Remove',
    Addition: 'Addition',
    New: 'New',
    'New Construction': 'New',
    'HVAC Changeout': 'Replacement',
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = 'source_http_request'
  await writeJson(source, capture.request)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents[capture.name],
  )
  async function emit(key, data) {
    await writeJson(key, data)
    await link(key + '_has_source_http_request', key, source)
  }
  const permit = 'property_improvement'
  await emit(permit, {
    permit_number: number,
    application_received_date: row.applied,
    permit_issue_date: day,
    permit_close_date: row.finaled,
    improvement_type: specific[row.work] || kind,
    improvement_action: action[row.work] || null,
    improvement_status: row.status === 'Complete' ? 'Completed' : 'Permitted',
    completion_date: null,
    contractor_type: null,
  })
  await emit('normalized_address', address)
  await link('property_improvement_has_address', permit, 'normalized_address')
  if (row.pin && row.pin !== 'ROW') {
    await emit('parcel', { parcel_identifier: row.pin })
    await link('parcel_has_property_improvement', 'parcel', permit)
  }
  await emit('file', {
    name: 'City of Flowery Branch permits issued by type ' + day.slice(0, 7),
    original_url: capture.request.url,
    file_format: 'pdf',
    document_type: 'BuildingPermit',
  })
  await link('property_improvement_has_file', permit, 'file')
  if (row.inspection) {
    await emit('inspection', {
      permit_number: number,
      completed_date: row.inspection,
    })
    await link('property_improvement_has_inspection', permit, 'inspection')
    await link('inspection_has_file', 'inspection', 'file')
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
