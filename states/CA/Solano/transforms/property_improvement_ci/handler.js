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
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163,
          195, 227, 258,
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
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a) throw Error('Page checksum failed')
  return binary(out)
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// Other editions use CID fonts and place adjacent columns in one TJ array.
// Accept only an unambiguous ToUnicode table and explicit column gaps.
function mappedStrings(pdf, bytes, pages) {
  const glyphs = new Map()
  for (const [, table] of pdf.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, code, v] of table.matchAll(/<([A-F0-9]{4})>\s*<([A-F0-9]{4})>/gi)) {
      const char = String.fromCharCode(parseInt(v, 16))
      if (glyphs.has(code) && glyphs.get(code) !== char) throw Error('Conflicting PDF character maps')
      glyphs.set(code, char)
    }
  }
  if (!glyphs.size || Number(pdf.match(/\/Count\s+(\d+)/)?.[1]) !== pages.size)
    throw Error('Unsupported Benicia PDF')
  const strings = []
  for (const refs of pages) {
    let text = ''
    for (const [, id] of refs.matchAll(/(\d+) 0 R/g)) {
      const start = pdf.indexOf('\n' + id + ' 0 obj\n')
      const match = /^\n\d+ 0 obj\s*<<\s*\/Filter \/FlateDecode\s*\/Length (\d+)\s*>>\s*stream\r?\n/.exec(
        pdf.slice(start),
      )
      if (!match) throw Error('Missing page stream')
      const pos = start + match[0].length
      text += inflate(bytes.slice(pos, pos + Number(match[1])))
    }
    const cells = [...text.matchAll(/Tm\s+\[([^\]]+)\] TJ/g)]
    if (!cells.length || cells.length !== text.split('BT').length - 1) throw Error('Unsupported PDF text')
    for (const [, cell] of cells) {
      for (const fragment of cell.split(/-\d{3,}\.\d+/)) {
        let s = ''
        for (const [, key] of fragment.matchAll(/<([^>]+)>/g)) {
          if (!glyphs.has(key)) throw Error('Unknown PDF character')
          s += glyphs.get(key)
        }
        if (s.trim()) strings.push(s)
      }
    }
  }
  return strings
}
const origin = 'https://www.ci.benicia.ca.us'
const directory = '/vertical/sites/%7BF991A639-AAED-4E1A-9735-86EA195E2C8D%7D/uploads/'
const months = 'January February March April May June July August September October November December'.split(
  ' ',
)
const permit = /^[A-Z]{1,6}-\d{2}-\d+$/
const day = (s) => new Date(s).toISOString().slice(0, 10)
function date(text) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(20\d\d)(?: (?:[01]?\d|2[0-3]):[0-5]\d)?$/.exec(text)
  if (!m) throw Error('Invalid permit timestamp')
  const d = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (day(d) !== d) throw Error('Invalid calendar day')
  return d
}
function path(month) {
  if (typeof month !== 'string' || !/^20\d\d-(?:0[1-9]|1[0-2])$/.test(month))
    throw Error('Invalid issued month')
  return directory + months[Number(month.slice(5)) - 1] + '_Issued_Report.pdf'
}
// The city's Excel PDF exporter splits a page into adjacent deflated content
// streams, sometimes even splitting a single text operator. Ignore font files.
function report(bytes, month) {
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete PDF')
  const pages = new Set()
  for (const [, refs] of pdf.matchAll(/\/Contents\s*(\[[\d R\s]+\]|\d+ 0 R)/g))
    pages.add(refs.replace(/\[ +/, '[').replace(/ +\]/, ']'))
  const strings = pdf.includes('beginbfchar')
    ? mappedStrings(pdf, bytes, pages)
    : literalStrings(pdf, bytes, pages)
  return parseRows(strings, month)
}
function literalStrings(pdf, bytes, pages) {
  if (!pages.size || !/\/N \d+\//.test(pdf) || Number(pdf.match(/\/N (\d+)\//)[1]) !== pages.size)
    throw Error('Unsupported Benicia PDF layout')
  const strings = []
  for (const refs of pages) {
    let text = ''
    for (const [, id] of refs.matchAll(/(\d+) 0 R/g)) {
      const start = pdf.indexOf('\r' + id + ' 0 obj\r')
      const match = /^\r\d+ 0 obj\r<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r?\n/.exec(pdf.slice(start))
      if (!match) throw Error('Missing Benicia report stream')
      const pos = start + match[0].length
      text += inflate(bytes.slice(pos, pos + Number(match[1])))
    }
    if (!text.includes('BT') || !text.includes('ET') || /<\w+>/.test(text))
      throw Error('Unsupported text encoding')
    for (const m of text.matchAll(/\(((?:\\.|[^\\()])*)\)/g)) strings.push(m[1].replace(/\\([()\\])/g, '$1'))
  }
  return strings
}
function parseRows(strings, month) {
  if (
    strings.slice(0, 6).join('|') !==
    'Record #|Record Type|Mbl|Date Submitted|Permit/License Issued Date|Address'
  )
    throw invalidSourceRecord;
  const offsets = strings.flatMap((v, i) => (permit.test(v) ? [i] : []))
  if (
    !offsets.length ||
    strings.filter((v) => /^(?:Residential|Commercial)$/.test(v)).length !== offsets.length ||
    new Set(offsets.map((i) => strings[i])).size !== offsets.length
  )
    throw Error('Ambiguous permit rows')
  return offsets.map((start, i) => {
    const row = strings.slice(start, offsets[i + 1])
    if (/^\d{1,2}\//.test(row[2])) row.splice(2, 0, '')
    const [number, type, parcel, submitted, issued] = row
    const applied = date(submitted),
      approved = date(issued)
    let line = row[5]
    if (!/, CA \d{5}$/.test(line)) line += row[6]
    const category = row.findIndex((v) => /^(Commercial|Residential)$/.test(v))
    const money = row.findIndex((v) => /^\s*\$/.test(v))
    if (
      !/Permit/.test(type) ||
      !/^(?:0|\d{8,10})?$/.test(parcel) ||
      (month && !approved.startsWith(month + '-')) ||
      applied > approved ||
      money < 6 ||
      category <= money ||
      category >= row.length - 1 ||
      !/, Benicia, CA 9\d{4}$/.test(line)
    )
      throw invalidSourceRecord;
    const contractor = row.slice(money + 1, category).filter((s) => s.trim())
    const phone = /^\(\d{3}\) \d{3} \d{4}$/.test(contractor.at(-1)) ? contractor.pop() : null
    return {
      number,
      type,
      parcel,
      applied,
      approved,
      line,
      description: row.slice(/, CA [0-9]{5}$/.test(row[5]) ? 6 : 7, money).join(''),
      contractor: contractor.join('').trim(),
      phone,
      category: row[category],
      subtype: row
        .slice(category + 1)
        .join('')
        .trim(),
    }
  })
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:UNASSIGNED|UNNAMED|UNKNOWN|UNK|NOT AVAILABLE|NOT ASSIGNED|NULL|NONE|N A|NA|VARIOUS|MULTIPLE|VACANT|TBA|TBD|TEST|UNAVAILABLE|INVALID|REDACTED|WITHHELD|PLACEHOLDER|NO (?:SITUS|ADDRESS|STREET)|BOX|X{2,})\b/
const suffix = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  STREET: 'St',
  DRIVE: 'Dr',
  ROAD: 'Rd',
  HIGHWAY: 'Hwy',
  COURT: 'Ct',
  WAY: 'Way',
  PLACE: 'Pl',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  PARKWAY: 'Pkwy',
  ALLEY: 'Aly',
  COVE: 'Cv',
  LOOP: 'Loop',
  SQUARE: 'Sq',
  ROW: 'Row',
  PASS: 'Pass',
  RUN: 'Run',
  PLAZA: 'Plz',
  PARK: 'Park',
  PATH: 'Path',
  WALK: 'Walk',
  GROVE: 'Grv',
  RIDGE: 'Rdg',
  BEND: 'Bnd',
  POINT: 'Pt',
  COMMON: 'Cmn',
}
const direction = { EAST: 'E', WEST: 'W', NORTH: 'N', SOUTH: 'S' }
function unit(text) {
  if (!text) return null
  const m = /^(?:UNIT|APT|STE|SUITE|SPACE|#) *(?:SUITE )?([A-Z\d]+(?:-[A-Z\d]+)*)$/.exec(text)
  if (!m || invalid.test(m[1]) || /^0+$|^(?:UNIT|APT|STE|SUITE|SPACE|BLDG)$/.test(m[1]))
    throw invalidSourceRecord;
  return m[1]
}
function site(line, city, zip, secondary = '') {
  const m = /^([1-9]\d{0,5}) ([A-Z\d][A-Z\d '.-]*?) ([A-Z]+)(?: ((?:UNIT|APT|STE|SUITE|SPACE|#).*))?$/.exec(
    line,
  )
  if (
    !m ||
    /^9{5,}$/.test(m[1]) ||
    invalid.test(line) ||
    invalid.test(city) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !suffix[m[3]] ||
    !/[A-Z]/.test(m[2]) ||
    /\b(?:UNIT|APT|STE|SUITE|SPACE|BLDG|LOT|PMB)\b/.test(m[2])
  )
    throw invalidSourceRecord;
  const inline = unit(m[4]),
    extra = unit(secondary)
  if (inline && extra && inline !== extra) throw Error('Conflicting site units')
  const parts = m[2].split(' ')
  const pre = parts.length > 1 && direction[parts[0]] ? direction[parts.shift()] : null
  const street = parts.join(' ')
  if (/\b(?:E|N|NE|NW|S|SE|SW|W)\b/.test(street)) throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: street,
    street_suffix_type: suffix[m[3]],
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    unit_identifier: inline || extra,
    route_number: null,
    city_name: city,
    county_name: 'Solano',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: null,
  }
}
function work(r) {
  const type = r.subtype + ' ' + r.type
  if (/\bGAS ?(?:PIPE)?LINE\b/i.test(r.description)) return 'GasInstallation'
  if (/Gas Line/i.test(type)) return 'GasInstallation'
  if (/Swimming Pool/i.test(type)) return 'PoolSpaInstallation'
  if (/Roof/i.test(type)) return 'Roofing'
  if (/Solar|Photovoltaic/i.test(type)) return 'Solar'
  if (/Electrical|Electric|EV Charging|Energy Storage|Subpanel/i.test(type)) return 'Electrical'
  if (/Mechanical|Furnace|Duct Replacement|Air Conditioner|Mini-Split/i.test(type)) return 'MechanicalHVAC'
  if (/Plumbing|Water Heater|Sewer|Water Line/i.test(type)) return 'Plumbing'
  if (/Window|Siding/i.test(type)) return 'ExteriorOpeningsAndFinishes'
  if (/Addition/i.test(type)) return 'BuildingAddition'
  return r.category === 'Residential' ? 'ResidentialConstruction' : 'CommercialConstruction'
}
function action(r) {
  const t = r.subtype
  if (/Replacement|Re-?roof/i.test(t) || /^Replace existing\b/i.test(r.description)) return 'Replacement'
  if (/TO BE REPAIRED/i.test(r.description)) return 'Repair'
  if (/Repairs/i.test(t)) return 'Repair'
  if (/Remodel|Alterations/i.test(t)) return 'Alteration'
  if (/Addition/i.test(t)) return 'Addition'
  if (/New Installation/i.test(t)) return 'New'
  return null
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const records = input.captures.captures,
    req = records[0]?.request
  const id = input.captures.request_identifier
  if (
    records.length !== 1 ||
    records[0].name !== 'report' ||
    req?.method !== 'GET' ||
    Object.keys(req.multiValueQueryString ?? {}).length ||
    !permit.test(id)
  )
    throw invalidSourceRecord;
  const rows = report(await readCaptureBytes('report'))
  const r = rows.find((v) => v.number === id)
  if (!r || rows.some((v) => origin + path(v.approved.slice(0, 7)) !== req.url))
    throw invalidSourceRecord;
  const m = /^(.+), (BENICIA), CA (9\d{4})$/.exec(clean(r.line))
  if (!m) throw Error('Ambiguous permit address')
  const line = m[1].replace(', UNIT ', ' UNIT ')
  // Spanish names without a suffix and Military East/West appear in the
  // issued reports. Leave the suffix empty rather than adding "Street".
  const bare = /^([1-9]\d{0,5}) ((?:CORTE|VISTA|VIA|BONITA|BUENA) [A-Z ]+|MILITARY (EAST|WEST))$/.exec(line)
  let address
  if (bare && !invalid.test(line) && !/\b(?:APT|STE|SUITE|UNIT|BLDG)\b/.test(line)) {
    address = {
      street_number: bare[1],
      street_name: bare[3] ? 'MILITARY' : bare[2],
      street_pre_directional_text: null,
      street_post_directional_text: direction[bare[3]] || null,
      street_suffix_type: null,
      unit_identifier: null,
      route_number: null,
      city_name: m[2],
      county_name: 'Solano',
      state_code: 'CA',
      country_code: 'US',
      postal_code: m[3],
      plus_four_postal_code: null,
    }
  } else address = site(line, m[2], m[3])
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function emit(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.report)
  await emit('normalized_address', address)
  await emit('property_improvement', {
    permit_number: r.number,
    application_received_date: r.applied,
    permit_issue_date: r.approved,
    improvement_type: work(r),
    improvement_status: 'Permitted',
    improvement_action: action(r),
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  // Some sheets supply zero or drop leading digits in Mbl. Never reconstruct an APN.
  if (/^(?!0{10}$)\d{10}$/.test(r.parcel)) {
    await emit('parcel', { parcel_identifier: r.parcel })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await emit('property', {
      parcel_identifier: r.parcel,
      property_legal_description_text: null,
      property_type: 'LandParcel',
      property_usage_type: r.category,
    })
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }
  await emit('file', {
    name: 'Benicia issued permit ' + r.number + ' ' + r.type + ' ' + r.subtype,
    original_url: req.url,
    file_format: 'pdf',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // The contractor column also holds personal names. Capitalization alone
  // cannot establish a company or justify attributing a phone number to one.
  if (
    /\b(?:LLC|INC|CORP|CO|COMPANY|ELECTRIC|MECHANICAL|CONSTRUCTION|ROOFING|PLUMBING|SOLAR|HEATING|BUILDERS|CONTRACTING|RENOVATIONS|SYSTEMS|ENERGY)\b/i.test(
      r.contractor,
    )
  ) {
    await emit('company', { name: r.contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
    if (r.phone) {
      await emit('communication', { phone_number: '+1' + r.phone.replace(/\D/g, ''), email_address: null })
      await link('company_has_communication', 'company', 'communication')
    }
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
