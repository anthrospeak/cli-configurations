// City of Douglasville, GA, Monthly Building Department Permit Reports.
// The city publishes separately versioned PDFs. Only the issue month selects a source.
const reports = {
  "2026-01": "/files/assets/city/v/1/community-development/documents/building-division/monthly-building-department-permit-report/2026/january-2026-building-permit-report.pdf",
  "2026-02": "/files/assets/city/v/1/community-development/documents/building-division/monthly-building-department-permit-report/2026/february-2026-building-permit-report.pdf",
  "2026-03": "/files/assets/city/v/2/community-development/documents/building-division/monthly-building-department-permit-report/2026/march-2026-building-permit-report-revised.pdf",
  "2026-04": "/files/assets/city/v/1/community-development/documents/building-division/monthly-building-department-permit-report/2026/douglasville-monthly-permit-report-april-2026.pdf",
  "2026-05": "/files/assets/city/v/1/community-development/documents/building-division/monthly-building-department-permit-report/2026/may-2026-building-permit-report.pdf",
  "2026-06": "/files/assets/city/v/2/community-development/documents/building-division/monthly-building-department-permit-report/2026/june-2026-building-permit-report.pdf",
  "2026-07": "/files/assets/city/v/1/community-development/documents/building-division/monthly-building-department-permit-report/2026/july-2026-building-permit-report.pdf",
  "2026-08": "/files/content/city/v/24/departments/community-development/building-division/monthly-building-department-permit-reports/august-2026-buildling-permit-report.pdf",
  "2026-09": "/files/assets/city/v/1/community-development/documents/building-division/monthly-building-department-permit-report/2026/douglasville-monthly-permit-report-9.2026.pdf",
  "2026-10": "/files/assets/city/v/1/community-development/documents/building-division/monthly-building-department-permit-report/2026/douglasville-monthly-permit-report-10.2026.pdf"
}
function reportURL(month) {
  if (!reports[month]) throw Error('No supported city permit report for ' + month)
  return 'https://www.douglasvillega.gov' + reports[month]
}

// Bounded DEFLATE decoder for the PDF page streams in the standalone CLI runtime.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || (bytes[1] & 32)) throw Error('Unexpected PDF compression')
  let cursor = 2, bits = 0, count = 0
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
      literal = decoder(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8))
      distance = decoder(Array(32).fill(5))
    } else if (kind === 2) {
      const nl = read(5) + 257, nd = read(5) + 1, nc = read(4) + 4
      const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15]
      const widths = Array(19).fill(0)
      for (let i = 0; i < nc; i++) widths[order[i]] = read(3)
      const next = decoder(widths), lengths = []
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
      if (key < 256) { output[length++] = key; continue }
      const l = key - 257
      const shift = (l >> 2) - 1
      const size = l < 8 ? l + 3 : l === 28 ? 258 : 3 + ((4 + (l & 3)) << shift) + read(shift)
      const d = distance()
      const extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + read(extra)
      if (back > length || length + size > output.length || d >= 30 || l > 28) throw Error('Invalid PDF back-reference')
      for (let j = 0; j < size; j++) { output[length] = output[length - back]; length++ }
    }
  } while (!final)
  return output.subarray(0, length)
}

function validDate(day) {
  return typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day
}

// In this DevExpress report the two embedded Identity-H fonts encode
// printable ASCII at glyph = character - 29. Check headers and row totals.
function extract(bytes, month) {
  if (bytes.length > 4000000) throw Error('Unexpected city report size')
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Invalid permit PDF')
  const streams = /<<\s*\/Filter\s*\/FlateDecode\s*\/Length (\d+)\s*>>\s*stream\r?\n/g
  const cells = [], pages = []
  let match, block = 0
  while ((match = streams.exec(pdf))) {
    const offset = streams.lastIndex
    streams.lastIndex += Number(match[1])
    const text = Buffer.from(inflate(bytes.subarray(offset, streams.lastIndex))).toString()
    if (!text.includes('BT /FNT')) continue
    // Linearized first pages can split a text object across multiple streams.
    if (/^\s*q 0 [0-9.]+ 792 612 re/.test(text)) pages.push(text)
    else if (pages.length) pages[pages.length - 1] += text
    else throw Error('Unrecognized permit page')
  }
  if (pages.length !== (pdf.match(/\/Type\s*\/Page\b/g) || []).length) throw Error('Incomplete PDF pages')
  for (const text of pages) {
    block++
    for (const cell of text.matchAll(/BT \/FNT\d+ [\d.]+ Tf (?:[.\d]+ w 2 Tr )?([.\d]+) ([.\d]+) Td ([\s\S]*?) ET/g)) {
      const x = +cell[1], y = +cell[2]
      if (![24.48, 26.64, 83.52, 176.4, 311.76].includes(x)) continue
      const value = cell[3].split(/[-\d.]+ [-\d.]+ Td /).map(line => {
        let decoded = ''
        for (const part of line.matchAll(/<([\da-f]+)>/ig)) {
          if (part[1].length % 4) throw Error('Invalid text cell')
          for (let i = 0; i < part[1].length; i += 4)
            decoded += String.fromCharCode(29 + parseInt(part[1].slice(i,i+4),16))
        }
        return decoded
      }).join(' ').trim().replace(/\s+/g,' ')
      cells.push({ block, x, y, value })
    }
  }
  const total = cells.filter(c => c.x === 176.4)
  if (!cells.some(c => /^Douglasville Monthly Permit Lis/.test(c.value)) ||
      !cells.some(c => c.value === 'Project # Date Issued') ||
      !cells.some(c => c.value.startsWith('Total Permits Issue')) ||
      total.length !== 1 || !/^\d+$/.test(total[0].value)) throw invalidSourceRecord;
  const rows = []
  let project
  function field(c, x) {
    const hits = cells.filter(a => a.block === c.block && a.x === x && Math.abs(a.y - c.y) < 0.5)
    if (hits.length > 1) throw Error('Conflicting permit fields')
    return hits[0]?.value || ''
  }
  for (const c of cells.filter(t => t.x === 24.48)) {
    if (/^J\d{2}-\d{4}$/.test(c.value)) {
      if (project) throw Error('Missing issue date')
      project = c
      continue
    }
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(c.value)
    if (!m) continue
    const issued = m[3] + '-' + m[1] + '-' + m[2]
    if (!validDate(issued) || !issued.startsWith(month + '-')) throw Error('Invalid issue date for report')
    if (project && (project.block !== c.block || project.y <= c.y || project.y - c.y > 60))
      throw Error('Project and date not in the same row')
    rows.push({
      issued, project: project?.value || null, address: project ? field(project,83.52) : '',
      permit: project ? field(project,311.76) : '', construction: field(c,311.76),
    })
    project = null
  }
  if (project || rows.length !== Number(total[0].value)) throw invalidSourceRecord;
  return rows
}

function selected(bytes, issued, project) {
  const rows = extract(bytes, issued.slice(0,7)).filter(r => r.project === project && r.issued === issued)
  if (rows.length !== 1) throw invalidSourceRecord;
  return rows[0]
}
const suffixes = 'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(' ')
const expanded = {
  OVERPASS: 'Opas', TERRACE: 'Ter', ROAD: 'Rd', DRIVE: 'Dr', WAY: 'Way', TRAIL: 'Trl',
  STREET: 'St', COURT: 'Ct', LANE: 'Ln', AVENUE: 'Ave', CIRCLE: 'Cir', PARKWAY: 'Pkwy',
  BOULEVARD: 'Blvd', PLACE: 'Pl', HIGHWAY: 'Hwy', CROSSING: 'Xing', RIDGE: 'Rdg',
}
const suffix = s => expanded[s] || suffixes.find(x => x.toUpperCase() === s)
const placeholder = /\b(UNKNOWN|UNK|UNKN|TBD|TBA|NULL|NONE|N A|NA|UNNAMED|NO NAME|NONAME|NO STREET|NO ADDRESS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNASSIGNED|PENDING|UNAVAILABLE|UNADDRESSED|UNDEFINED|UNDETERMINED|X+|T\.B\.D|N\.A|UNLISTED|NOT APPLICABLE|NOT KNOWN|NOT PROVIDED|UNKNOWN STREET|UNDEVELOPED|ADDRESS PENDING)\b/

// Only the left-hand site column describes the project. The city, state and
// ZIP printed on the right belong to the applicant's contact address.
function siteAddress(line) {
  const words = line.toUpperCase().split(' ')
  const number = words.shift()
  const unit = /^(UNIT|APT|STE|SUITE|#)$/.test(words.at(-2)) ? words.splice(-2)[1] : null
  const type = suffix(words.pop())
  const pre = /^(N|E|S|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z][A-Z '.-]*$/.test(name) ||
      placeholder.test(name) || /\b(UNIT|SUITE|LOT|BLDG|APT|STE|N|E|S|W|NE|NW|SE|SW)\b/.test(name) ||
      !type || (unit !== null && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || placeholder.test(unit) || /^0+$/.test(unit))))
    throw invalidSourceRecord;
  return {
    street_number: number, street_name: name, street_suffix_type: type, street_pre_directional_text: pre,
    street_post_directional_text: null, unit_identifier: unit, city_name: null, county_name: 'Douglas',
    state_code: 'GA', country_code: 'US', postal_code: null, plus_four_postal_code: null, route_number: null,
  }
}

function improvement(row) {
  const types = {
    'Res New Construction': 'ResidentialConstruction', 'Com New Construction': 'CommercialConstruction',
    'Res Alteration': 'ResidentialConstruction', 'Com Alteration': 'CommercialConstruction',
    'Res Addition': 'BuildingAddition', 'Com Addition': 'BuildingAddition', 'Pool - Res': 'PoolSpaInstallation',
    'Demolition - Interior': 'Demolition', 'Demolition - Structure': 'Demolition', Window: 'ExteriorOpeningsAndFinishes',
    'Fire Restoration': 'GeneralBuilding', 'Fire Sprinkler': 'FireProtectionSystem', Deck: 'GeneralBuilding',
    Plumbing: 'Plumbing', HVAC: 'MechanicalHVAC', Electrical: 'Electrical', 'Accessory Structure': 'GeneralBuilding',
    'Retaining Wall': 'GeneralBuilding', 'Temporary Construction Trailer': 'GeneralBuilding',
  }
  const type = types[row.permit]
  if (!type) throw Error('Unsupported or missing permit type')
  function action(s) {
    if (/\bnew\b/i.test(s)) return 'New'
    if (/\baddition\b/i.test(s)) return 'Addition'
    if (/\balteration\b/i.test(s)) return 'Alteration'
    if (/\b(demolition|demo)\b/i.test(s)) return 'Remove'
    if (/\breplacement\b/i.test(s)) return 'Replacement'
    if (/\b(repair|restoration)\b/i.test(s)) return 'Repair'
    return null
  }
  const a = action(row.permit), b = action(row.construction)
  if (a && b && a !== b) throw Error('Conflicting permit actions')
  return {
    permit_number: row.project, permit_issue_date: row.issued, improvement_type: type,
    improvement_status: 'Permitted', improvement_action: a || b, contractor_type: null, completion_date: null,
  }
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [capture, extra] = input.captures.captures
  const m = /^permit-(\d{4}-\d\d-\d\d)-(j\d{2}-\d{4})$/.exec(capture?.name)
  if (extra || !m || !validDate(m[1]) || capture.request.url !== reportURL(m[1].slice(0,7)))
    throw invalidSourceRecord;
  const row = selected(readCaptureBytes(capture.name), m[1], m[2].toUpperCase())
  const site = siteAddress(row.address)
  const permit = improvement(row)
  const link = (type, from, to) => writeRelationship({ name: type, type, from, to })
  await writeJson('source_http_request', capture.request)
  if (input.capture_documents)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents[capture.name])
  await writeJson('normalized_address', site)
  await writeJson('property_improvement', permit)
  await writeJson('file', {
    name: 'City of Douglasville, GA Monthly Permit List ' + row.issued.slice(0,7),
    original_url: capture.request.url, file_format: 'pdf',
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
  for (const name of ['property_improvement','file','normalized_address'])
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
