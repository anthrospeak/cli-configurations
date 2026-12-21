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
const root = 'https://www.stancounty.com/planning/bp/permitactivity/'
const permit = /^BLD\d{4}-\d+$/
const url = month => root + month.slice(0,4) + '/' + month + '.pdf'
function day(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (!m) throw Error('Missing or invalid report date')
  const iso = m[3] + '-' + m[1].padStart(2,'0') + '-' + m[2].padStart(2,'0')
  if (new Date(iso).toISOString().slice(0,10) !== iso) throw invalidSourceRecord;
  return iso
}

// Read the county's text report by PDF page, including descriptions that
// continue onto another page. The website may prepend a display script.
function pages(bytes) {
  const pdf = binary(bytes)
  if (!pdf.slice(0,512).includes('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete PDF')
  const objects = new Map()
  for (const m of pdf.matchAll(/^(\d+) 0 obj\s*\n([\s\S]*?)^endobj/gm)) {
    if (objects.has(m[1])) throw Error('Duplicate PDF object')
    objects.set(m[1], m[2])
  }
  const trees = [...objects.values()].filter(o => /\/Type\s*\/Pages\b/.test(o))
  if (trees.length !== 1) throw Error('Unrecognized page tree')
  const ids = [...trees[0].match(/\/Kids\s*\[([^\]]+)\]/)[1].matchAll(/(\d+) 0 R/g)]
  if (!ids.length || ids.length !== Number(trees[0].match(/\/Count (\d+)/)[1])) throw Error('Incomplete report')
  return ids.map(([,id], i) => {
    const page = objects.get(id)
    const obj = objects.get(page.match(/\/Contents (\d+) 0 R/)[1])
    const len = Number(objects.get(obj.match(/\/Length (\d+) 0 R/)[1]))
    const data = /stream\r?\n/.exec(obj)
    if (!data || !len || !obj.includes('/FlateDecode')) throw Error('Unexpected page format')
    const start = data.index + data[0].length
    const text = inflate(Uint8Array.from(obj.slice(start, start + len), c => c.charCodeAt(0)))
    const cells = [...text.matchAll(/ ([\d.]+) ([\d.]+) Td \((.*)\) Tj/g)].map(([,x,y,s]) => ({
      x: Number(x), y: Number(y), text: s.replace(/\\([()\\])/g, '$1').trim(),
    }))
    if (cells.length !== (text.match(/ T[jJ]\b/g) || []).length ||
        cells.at(-1)?.text !== 'Page ' + (i+1) + ' of ' + ids.length ||
        cells.slice(1,9).map(c => c.text).join('|') !==
          'PERMITS: ISSUED|Permit #|APN/Project Description|Site Address|Valuation|Received|Issued|Finaled')
      throw invalidSourceRecord;
    return cells
  })
}

function report(bytes, month) {
  const rows = new Map()
  let category, active, subtotal = 0, masterPlans = 0, total
  for (const cells of pages(bytes)) {
    const dates = cells[0].text.split(' - ').map(day)
    if (dates.length !== 2 || dates[0] !== month + '-01' ||
        new Date(Date.parse(dates[1])+86400000).toISOString().slice(8,10) !== '01' ||
        dates[1].slice(0,7) !== month) throw invalidSourceRecord;
    const body = cells.slice(9,-3)
    for (let i=0; i<body.length; i++) {
      const c = body[i]
      if (c.x < 41 && c.text.startsWith('Building/Permit/')) {
        if (subtotal) throw Error('Missing permit subtotal')
        category = c.text.split('/').at(-1)
        active = null
      } else if (c.x < 41 && /^MP\d{4}-\d+-$/.test(c.text)) {
        // The report counts master plan templates with no assigned site.
        // Reconcile them separately from issued BLD site permits.
        if (body[i+1]?.x !== c.x || !body[i+1].text.startsWith('ELEV') ||
            !body.some(v => v.y === c.y && v.x >= 290 && v.x < 320 && v.text === '0'))
          throw Error('Unrecognized master plan row')
        masterPlans++
        subtotal++
        active = null
      } else if (c.x < 41 && permit.test(c.text)) {
        if (!category || rows.has(c.text)) throw invalidSourceRecord;
        const line = []
        // The PDF writes a wrapped street before the remaining date cells.
        while (i + 1 < body.length) {
          const cell = body[i+1]
          const wrapped = cell.x >= 360 && cell.x < 465 &&
            Math.abs(c.y - cell.y - 9) < 0.01 && line.at(-1)?.x === cell.x
          if (cell.y !== c.y && !wrapped) break
          line.push(body[++i])
        }
        function column(min, max, optional = false) {
          const values = line.filter(v => v.x >= min && v.x < max)
          if (values.length > 1 || (!optional && !values.length)) throw Error('Ambiguous cell in ' + c.text)
          return values[0]?.text || ''
        }
        const received = column(545,615,true)
        const finaled = column(682,750,true)
        active = {
          number: c.text, category, description: '',
          apn: column(130,290,true), address: line.filter(v => v.x >= 290 && v.x < 465).map(v => v.text).join(' '),
          received: received ? day(received) : null, issued: day(column(615,682)),
          finaled: finaled ? day(finaled) : null,
        }
        rows.set(c.text, active)
        subtotal++
      } else if (c.text === 'Subtotal:') {
        if (Number(body[++i]?.text) !== subtotal) throw Error('Category count disagreement')
        subtotal = 0
        category = active = null
      } else if (c.text === 'Grand Total:') {
        if (total !== undefined) throw Error('Multiple report totals')
        total = Number(body[++i]?.text)
      } else if (active) {
        active.description += ' ' + c.text
      }
    }
  }
  if (subtotal || total !== rows.size + masterPlans) throw invalidSourceRecord;
  return rows
}
function selected(rows, number, issued) {
  const r = rows.get(number)
  if (!r || r.issued !== issued || (r.received && r.received > r.issued) ||
      (r.finaled && r.finaled < r.issued)) throw Error('Missing permit or conflicting dates')
  if (r.apn && !/^\d{3}-\d{3}-\d{3}$/.test(r.apn)) throw invalidSourceRecord;
  // Secondary premises sometimes occur only in the scope of work.
  // Do not link the building address as though it identified a specific suite.
  if (/\b(?:SUITES?|APARTMENTS?|APT|SPACES?)\s+#?[A-Z0-9]+\b/i.test(r.description) ||
      /\bUNIT\s+#(?:\d+|[A-Z])\b/i.test(r.description))
    throw Error('Unit information in description requires review')
  return r
}
const clean = val => String(val ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const suffixes = 'ALY AVE BLVD CIR CT DR EXPY FWY HWY LN LOOP PKWY PL PLZ RD SQ ST TER TRL WAY CT CV PT ROW PATH RTE RUN WALK XING'.split(' ')
function street(raw) {
  const match = /^(\d+[A-Z]?) (.+?)(?: (?:#|UNIT |APT |STE )\s*([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(clean(raw))
  if (!match || /^0+/.test(match[1]) || /\b(?:UNKNOWN|UNASSIGNED|VARIOUS|VACANT|TBD|NONE|UNAVAILABLE|NULL|UNIT|APT|STE|SUITE|LOT|SPACE|NO ADDRESS|PO BOX)\b|[^A-Z0-9 '.-]/.test(match[2]) ||
      match[3] && /^(?:\d+-\d+|UNKNOWN|NONE|TBD|0+)$/.test(match[3])) throw invalidSourceRecord;
  const parts = match[2].split(' ')
  const pre = /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(parts[0]) ? parts.shift() : null
  const end = parts.at(-1)
  const suffix = suffixes.includes(end) ? parts.pop() : null
  const name = parts.join(' ')
  if (!/[A-Z]/.test(name) || /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
      (!suffix && parts.some(word => suffixes.includes(word)))) throw Error('Ambiguous street name')
  return {
    street_number: match[1], street_name: name, street_pre_directional_text: pre,
    street_suffix_type: suffix && suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: null, unit_identifier: match[3] || null, route_number: null,
    city_name: null, postal_code: null, plus_four_postal_code: null,
    county_name: 'Stanislaus', state_code: 'CA', country_code: 'US',
  }
}
function writer({input, writeJson, writeRelationship}) {
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  async function evidence(name, request) {
    await writeJson('source_http_request', request)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents[name])
  }
  async function emit(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  return {link, evidence, emit}
}
function classify(r) {
  const scope = clean(r.description).split(/\bC\/S\b/)[0]
  const categories = {
    Demolition: 'Demolition', 'Electrical Service': 'Electrical', Solar: 'Solar',
    HVAC: 'MechanicalHVAC', 'Water Heater': 'Plumbing', 'Residential Pools': 'PoolSpaInstallation',
    'Sewer Connection Special Proj': 'UtilitiesConnection', 'Gas Service Reconnect': 'GasInstallation',
    'Manufactured - Mobile Home': 'MobileHomeRV', 'Residential Additions': 'BuildingAddition',
    'Stucco - Siding': 'ExteriorOpeningsAndFinishes',
  }
  let type = categories[r.category]
  if (!type && /Reroof/i.test(r.category)) type = 'Roofing'
  if (!type && (/^Residential /.test(r.category) || /\b(?:SINGLE FAMILY DWELLING|ACCESSORY DWELLING UNIT)\b/.test(scope)))
    type = 'ResidentialConstruction'
  if (!type && /^Commercial /.test(r.category)) type = 'CommercialConstruction'
  let action = null
  if (type === 'Demolition') action = 'Remove'
  else if (type === 'BuildingAddition') action = 'Addition'
  else if (/\b(?:REPLAC(?:E|ING|EMENT)|CHANGE[ -]?OUT|TEAR OFF AND REROOF)\b/.test(scope)) action = 'Replacement'
  else if (/\b(?:MODIFICATION|REMODEL|ALTERATION)\b/.test(scope) || r.category === 'Residential Remodel') action = 'Alteration'
  else if (/\bREPAIRS?\b/.test(scope) && !/REROOF/.test(scope)) action = 'Repair'
  else if (/\bNEW (?:DWELLING|BUILDING|HOUSE|RESIDENCE|GARAGE)\b/.test(scope)) action = 'New'
  return {improvement_type: type || 'GeneralBuilding', improvement_action: action}
}
async function mapPreparedRecord(ctx) {
  const {input, readCaptureBytes} = ctx
  const [cap] = input.captures.captures
  const req = cap?.request
  const month = /\/(\d{4}-(?:0[1-9]|1[0-2]))\.pdf$/.exec(req?.url)?.[1]
  const number = input.captures.request_identifier
  if (!month || req.url !== url(month) || req.method !== 'GET' || Object.keys(req.multiValueQueryString ?? {}).length ||
      cap.name !== 'report' || input.captures.captures.length !== 1 || !permit.test(number))
    throw invalidSourceRecord;
  const rows = report(await readCaptureBytes('report'), month)
  const r = selected(rows, number, rows.get(number)?.issued)
  if (!r.issued.startsWith(month)) throw Error('Permit falls outside report month')
  const address = street(r.address)
  const {link, evidence, emit} = writer(ctx)
  await evidence('report', req)
  await emit('normalized_address', address)
  await emit('property_improvement', {
    permit_number: number, application_received_date: r.received, permit_issue_date: r.issued,
    permit_close_date: r.finaled, improvement_status: r.finaled ? 'Completed' : 'Permitted',
    completion_date: null, contractor_type: null, ...classify(r),
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (r.apn && r.apn !== '000-000-000') {
    await emit('parcel', {parcel_identifier: r.apn.replaceAll('-', '')})
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  await emit('file', {name: 'Stanislaus County Permits Issued ' + month, file_format: 'pdf', original_url: req.url})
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
