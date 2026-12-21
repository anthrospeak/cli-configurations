// City of Spring Hill monthly reports. Accept only verified layouts.
const reports = {
  '2026-01': 'https://www.springhilltn.org/DocumentCenter/View/1350/January-2026',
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
      if ((size ^ read(16)) !== 65535 || length + size > output.length)
        throw Error('Bad stored block')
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

function iso(value) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(value)
  if (!m) throw Error('Missing date')
  const d = m[3] + '-' + m[1] + '-' + m[2]
  if (!validDate(d)) throw Error('Invalid date')
  return d
}

// Resolve each text page's own font resources. Font numbers change between pages.
function extract(bytes, month) {
  if (!reports[month] || bytes.length > 2000000) throw Error('Unsupported permit report')
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete PDF')
  const objects = new Map()
  for (const m of pdf.matchAll(/^(\d+) 0 obj\s*([\s\S]*?)\nendobj/gm)) {
    if (objects.has(m[1])) throw Error('Duplicate object')
    objects.set(m[1], m[2])
  }
  const fontMap = new Map()
  for (const [id, obj] of objects) {
    const ref = /\/ToUnicode (\d+) 0 R/.exec(obj)
    if (!ref) continue
    const codes = /([0-9]+) beginbfchar (.*?) endbfchar/.exec(objects.get(ref[1]))
    if (!codes) throw Error('Missing glyphs')
    const map = new Map()
    for (const m of codes[2].matchAll(/<([\dA-F]{4})> <F0([\dA-F]{2})>/g))
      map.set(m[1], String.fromCharCode(parseInt(m[2], 16)))
    if (map.size !== +codes[1]) throw Error('Incomplete glyph map')
    fontMap.set(id, map)
  }
  const cells = []
  const pages = [...objects.values()].filter((s) => /\/Type \/Page\b/.test(s))
  if (pages.length !== 24) throw Error('Unexpected issue report pagination')
  // Page one is a vector chart. Preserve it and all 23 text pages in the capture.
  for (const [index, page] of pages.slice(1).entries()) {
    const content = /\/Contents \[ (\d+) 0 R \]/.exec(page)?.[1]
    const resource = /\/Resources (\d+) 0 R/.exec(page)?.[1]
    const fonts = new Map()
    for (const f of objects.get(resource).matchAll(/\/F(\d+) (\d+) 0 R/g))
      fonts.set(f[1], fontMap.get(f[2]))
    const stream = objects.get(content)
    const header = /^<<\s*\/Filter \/FlateDecode\s*\/Length (\d+)\s*>>\s*stream\r?\n/.exec(stream)
    if (!header || stream.slice(header[0].length + Number(header[1])).trim() !== 'endstream')
      throw Error('Invalid page stream')
    const raw = stream.slice(header[0].length, header[0].length + Number(header[1]))
    const decoded = Buffer.from(inflate(Uint8Array.from(raw, (s) => s.charCodeAt(0)))).toString()
    const pageCells = []
    for (const block of decoded.matchAll(/BT\n([\s\S]*?)ET\n/g)) {
      const match =
        /\/F(\d+) [\d.]+ Tf\s+1 0 0.000000 -1 ([\d.]+) ([\d.]+) Tm\s*\[([\s\S]*?)\] TJ/.exec(
          block[1],
        )
      if (!match) throw Error('Unreadable permit cell')
      const font = fonts.get(match[1])
      let value = ''
      for (const glyph of match[4].matchAll(/<([^>]+)>/g)) {
        if (!font?.has(glyph[1])) throw Error('Unmapped permit glyph')
        value += font.get(glyph[1])
      }
      pageCells.push({
        page: index + 1,
        x: Math.round(+match[2]),
        y: Math.round(+match[3]),
        value: value.trim(),
      })
    }
    const labels = pageCells.map((c) => c.value)
    if (
      labels[0] !== 'PERMITS ISSUED BY TYPE (01/01/2026 TO 01/31/2026)' ||
      !labels.includes('Page ' + (index + 1) + ' of 23') ||
      !labels.includes('Application DateIssue DateExpirationLast Inspection Finaled Date') ||
      !labels.includes('Permit #Main AddressProject') ||
      !labels.includes('Fee Total') ||
      (!index && !labels.includes('FOR CITY OF SPRING HILL'))
    )
      throw invalidSourceRecord;
    cells.push(...pageCells)
  }
  const rows = []
  const ids = new Set()
  // The issue and application columns can continue on the next page.
  for (const [i, c] of cells.entries()) {
    if (c.x !== 731) continue
    const permit = c.value
    if (!/^(?:[CORE]-\d{5}-\d{2}|PLN-\d{6}-\d{4})$/.test(permit) || ids.has(permit))
      throw invalidSourceRecord;
    ids.add(permit)
    const top = cells
      .slice(Math.max(0, i - 15), i)
      .filter((r) => r.page === c.page && r.y >= c.y - 75 && r.y < c.y + 1000)
    const field = (x) =>
      top
        .filter((r) => r.x === x)
        .map((r) => r.value)
        .join(' ')
        .trim()
    const district = field(24589)
    if (!['Maury County', 'Williamson County'].includes(district))
      throw invalidSourceRecord;
    const tail = []
    for (const next of cells.slice(i + 1, i + 28)) {
      if (next.x === 731) break
      if (next.x === 14368 && next.value.startsWith('$')) {
        tail.push(next)
        break
      }
      if (/^\d\d\/\d\d\/\d{4}$/.test(next.value)) tail.push(next)
    }
    function get(x) {
      const hits = tail.filter((r) => r.x === x)
      if (hits.length !== 1) throw Error('Ambiguous date column')
      return hits[0]
    }
    const issued = iso(get(8034).value),
      applied = iso(get(4380).value)
    const fees = tail.filter((r) => r.x === 14368 && /^\$[\d,]+\.\d\d$/.test(r.value))
    if (issued.slice(0, 7) !== month || get(8034).y !== get(4380).y || fees.length !== 1)
      throw Error('Inconsistent date or fee')
    rows.push({
      permit,
      issued,
      applied,
      district,
      category: field(4380),
      work: field(8034),
      address: field(14368),
      status: field(11607),
      fee: Number(fees[0].value.slice(1).replaceAll(',', '')),
    })
  }
  const total = cells.findIndex((c) => c.value === 'GRAND TOTAL OF PERMITS:')
  if (total < 0 || Number(cells[total + 1].value) !== rows.length || !rows.length)
    throw invalidSourceRecord;
  return rows.filter((r) => r.district === 'Maury County' && !r.permit.startsWith('PLN-'))
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|ALL|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TR: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state = 'TN') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:[ -]?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:[ -]?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw invalidSourceRecord;
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;
  if (a.property_type === 'condo' && !unit && !inline) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Maury',
  }
}

function record(r) {
  if (r.status !== 'Issued/Open' || r.applied > r.issued)
    throw Error('Conflicting status or application')
  const kinds = {
    'Commercial Build Out': ['CommercialConstruction', 'Alteration'],
    'Commercial New Construction': ['CommercialConstruction', 'New'],
    'Residential New Construction': ['ResidentialConstruction', 'New'],
    'Residential Plumbing': ['Plumbing', null],
    'Commercial Plumbing': ['Plumbing', null],
    'Electrical PermitElectrical': ['Electrical', null],
    'Building OtherMechanical': ['MechanicalHVAC', null],
    'Building OtherFence': ['Fencing', null],
    'Building OtherDemolition': ['Demolition', 'Remove'],
    'Building OtherPool-In Ground': ['PoolSpaInstallation', null],
    'Building OtherDeck': ['GeneralBuilding', null],
    'Building OtherShed': ['GeneralBuilding', null],
  }
  // Some text objects combine category, workclass and the address in a single cell.
  const merged =
    /^(Electrical PermitElectrical|Building Other(?:Mechanical|Fence|Demolition|Pool-In Ground|Deck|Shed))(\d.*)$/.exec(
      r.category,
    )
  if (merged && (r.address || r.work)) throw invalidSourceRecord;
  const kind = merged?.[1] || r.work || r.category
  if (!Object.hasOwn(kinds, kind)) throw Error('Unsupported workclass')
  const prefix = {
    'Building Commercial': 'C',
    'Building Residential': 'R',
    'Building Other': 'O',
    'Electrical Permit': 'E',
  }
  const group = Object.keys(prefix).find((k) => r.category.startsWith(k))
  if (!group || !r.permit.startsWith(prefix[group] + '-')) throw invalidSourceRecord;
  const line = /^([^,]+), ([a-zA-Z .'-]+), (TN) (\d{5})$/.exec(merged?.[2] || r.address)
  if (
    !line ||
    !/^37\d{3}$/.test(line[4]) ||
    /\b(?:PROJECT ADDRESS|EXAMPLE|LOT|BLDG|BUILDING|PHASE)\b/i.test(line[1])
  )
    throw invalidSourceRecord;
  const site = siteOf({ street: line[1], city: line[2], state: line[3], zip: line[4] })
  const [improvement_type, improvement_action] = kinds[kind]
  return {
    site,
    permit: {
      permit_number: r.permit,
      permit_issue_date: r.issued,
      application_received_date: r.applied,
      fee: r.fee,
      improvement_status: 'Permitted',
      improvement_type,
      improvement_action,
      contractor_type: null,
      completion_date: null,
    },
  }
}
function selected(bytes, issued, number) {
  const rows = extract(bytes, issued.slice(0, 7)).filter(
    (r) => r.permit === number && r.issued === issued,
  )
  if (rows.length !== 1) throw invalidSourceRecord;
  return record(rows[0])
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [c, ...extra] = input.captures.captures
  const m = /^permit-(\d{4}-\d\d-\d\d)-([core]-\d{5}-\d\d)$/.exec(c?.name)
  if (
    !m ||
    !validDate(m[1]) ||
    extra.length ||
    c.request?.method !== 'GET' ||
    Object.keys(c.request).length !== 2 ||
    input.captures.sourceUrl !== c.request.url ||
    c.path !== 'captures/' + c.name + '.pdf' ||
    c.request.url !== reports[m[1].slice(0, 7)] ||
    c.type !== 'pdf' ||
    !input.capture_documents?.[c.name]
  )
    throw invalidSourceRecord;
  const { site, permit } = selected(readCaptureBytes(c.name), m[1], m[2].toUpperCase())
  const link = (type, from, to) => writeRelationship({ name: type, type, from, to })
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[c.name],
  )
  await writeJson('normalized_address', site)
  await writeJson('property_improvement', permit)
  await writeJson('file', {
    name: 'Spring Hill, TN Permits Issued by Type ' + m[1].slice(0, 7),
    original_url: c.request.url,
    file_format: 'pdf',
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
  for (const name of ['property_improvement', 'file', 'normalized_address'])
    await link(name + '_has_source_http_request', name, 'source_http_request')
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
