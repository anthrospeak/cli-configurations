// QuickJS has no ZIP or zlib module. Decode only the county's weekly
// XLSX members and verify their lengths and CRCs before reading any cells.
function inflate(data, size) {
  const output = new Uint8Array(size)
  let pos = 0,
    offset = 0
  function bits(n) {
    if (pos + n > data.length * 8) throw Error('Short DEFLATE stream')
    let value = 0
    for (let i = 0; i < n; i++, pos++) value |= ((data[pos >> 3] >> (pos & 7)) & 1) << i
    return value
  }
  function tree(lengths) {
    const tables = Array.from({ length: 16 }, () => [])
    let code = 0
    for (let n = 1; n <= 15; n++) {
      code *= 2
      for (let i = 0; i < lengths.length; i++) if (lengths[i] === n) tables[n][code++] = i
      if (code > 1 << n) throw Error('Invalid Huffman tree')
    }
    return () => {
      let k = 0
      for (let n = 1; n <= 15; n++) {
        k = 2 * k + bits(1)
        if (tables[n][k] !== undefined) return tables[n][k]
      }
      throw Error('Unknown Huffman code')
    }
  }
  function put(byte) {
    if (offset >= size) throw Error('Oversized worksheet')
    output[offset++] = byte
  }
  let last
  do {
    last = bits(1)
    const kind = bits(2)
    if (kind === 3) throw Error('Reserved DEFLATE block')
    if (kind === 0) {
      pos = (pos + 7) & ~7
      const n = bits(16)
      if (bits(16) !== (n ^ 65535)) throw Error('Corrupt block length')
      for (let i = 0; i < n; i++) put(bits(8))
      continue
    }
    let lit, dist
    if (kind === 1) {
      lit = tree(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
      dist = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const codes = Array(19).fill(0)
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
      for (let i = 0; i < nc; i++) codes[order[i]] = bits(3)
      const next = tree(codes),
        lengths = []
      while (lengths.length < nl + nd) {
        const x = next()
        if (x < 16) lengths.push(x)
        else {
          if (x === 16 && !lengths.length) throw Error('Missing repeat length')
          const n = x === 16 ? 3 + bits(2) : x === 17 ? 3 + bits(3) : 11 + bits(7)
          lengths.push(...Array(n).fill(x === 16 ? lengths[lengths.length - 1] : 0))
        }
      }
      if (lengths.length !== nl + nd || !lengths[256]) throw Error('Invalid literal table')
      lit = tree(lengths.slice(0, nl))
      dist = tree(lengths.slice(nl))
    }
    for (;;) {
      const l = lit()
      if (l < 256) {
        put(l)
        continue
      }
      if (l === 256) break
      const dBits = Math.max(0, ((l - 257) >> 2) - 1)
      const length =
        l === 285 ? 258 : l <= 264 ? l - 254 : 3 + ((4 + ((l - 257) & 3)) << dBits) + bits(dBits)
      const d = dist(),
        extra = (d >> 1) - 1
      if (d > 29 || l > 285) throw Error('Invalid DEFLATE symbol')
      const distance = d < 4 ? 1 + d : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      if (distance > offset) throw Error('Invalid worksheet back-reference')
      for (let n = 0; n < length; n++) put(output[offset - distance])
    }
  } while (!last)
  if (offset !== size || Math.ceil(pos / 8) !== data.length)
    throw Error('Incorrect worksheet length')
  return output
}

function worksheetFiles(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const u16 = (i) => view.getUint16(i, true),
    u32 = (i) => view.getUint32(i, true)
  const end = bytes.length - 22,
    files = new Map()
  if (end < 0 || u32(end) !== 0x06054b50 || u16(end + 10) > 80)
    throw Error('Expected weekly XLSX report')
  let p = u32(end + 16)
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(p) !== 0x02014b50) throw Error('Bad ZIP entry')
    const len = u16(p + 28),
      name = Buffer.from(bytes.subarray(p + 46, p + 46 + len)).toString()
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name) && name !== 'xl/worksheets/sheet1.xml')
      throw Error('Multiple worksheets')
    if (name === 'xl/sharedStrings.xml' || name === 'xl/worksheets/sheet1.xml') {
      const h = u32(p + 42),
        size = u32(p + 24),
        method = u16(p + 10)
      if (
        files.has(name) ||
        size > 3000000 ||
        u32(h) !== 0x04034b50 ||
        u16(p + 8) & 1 ||
        ![0, 8].includes(method)
      )
        throw Error('Unsupported weekly XLSX member')
      const start = h + 30 + u16(h + 26) + u16(h + 28)
      const data = bytes.subarray(start, start + u32(p + 20))
      const raw = method === 8 ? inflate(data, size) : data
      let crc = -1
      for (const byte of raw) {
        crc ^= byte
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
      }
      if (raw.length !== size || ~crc >>> 0 !== u32(p + 16)) throw Error('Corrupt workbook XML')
      files.set(name, Buffer.from(raw).toString())
    }
    p += 46 + len + u16(p + 30) + u16(p + 32)
  }
  if (files.size !== 2) throw Error('Missing workbook data')
  return files
}

function iso(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) || new Date(value).toISOString().slice(0, 10) !== value)
    throw invalidSourceRecord;
  return value
}
const publisher = 'https://www.eldoradocounty.ca.gov'
const pathPattern = /^\/files\/assets\/county\/v\/\d+\/documents\/land-use\/permit-activity-reports\/\d{4}\/[a-z0-9._-]+\.xlsx$/i

function usDate(value) {
  const date = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(value)
  if (!date) throw invalidSourceRecord;
  return iso(date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0'))
}

function category(r) {
  if (r.B === 'OPUS FOR SYMBIUM USE ONLY') {
    if (/\bPV\b/.test(r.C)) return 'Solar'
    if (r.C === 'RES ESS') return 'Electrical'
  }
  if (!/^(?:ONLINE )?(?:RESIDENTIAL|COMMERCIAL|ROOF REPLACEMENT)\b/.test(r.B)) return null
  const type = r.B + ' ' + r.C
  if (/\b(?:ROOF REPLACEMENT|RE-ROOF|REROOF)\b/.test(type)) return 'Roofing'
  if (/\bSOLAR\b/.test(type)) return 'Solar'
  if (/\bELECTRICAL\b/.test(type)) return 'Electrical'
  if (/\bMECHANICAL\b/.test(type)) return 'MechanicalHVAC'
  if (/\bPLUMBING\b/.test(type)) return 'Plumbing'
  if (/\bPOOL SPA\b/.test(type)) return 'PoolSpaInstallation'
  if (/\bDEMOLITION\b/.test(type)) return 'Demolition'
  if (/\bGRADING\b/.test(type)) return 'SiteDevelopment'
  if (r.C === 'ADDITION') return 'BuildingAddition'
  if (/^(?:ONLINE )?RESIDENTIAL(?: ACCESSORY (?:DWELLING UNIT|STRUCTURE))?$/.test(r.B)) return 'ResidentialConstruction'
  return r.B === 'COMMERCIAL' ? 'CommercialConstruction' : null
}

function permits(bytes) {
  const files = worksheetFiles(bytes)
  const strings = Array.from(files.get('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g), ([, node]) =>
    Array.from(node.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g), m => m[1]).join('').trim()
      .replace(/&(amp|lt|gt|quot|apos);/g, (_, k) => ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"})[k]))
  const xml = files.get('xl/worksheets/sheet1.xml')
  const rows = [], seen = new Set()
  let count = 0
  for (const [, cells] of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    count++
    const r = {}
    for (const [, col, n, attrs, inner] of cells.matchAll(/<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const v = /^<v>(\d+)<\/v>$/.exec(inner)
      if (!v || !attrs.includes('t="s"') || Number(n) !== count || col in r || strings[+v[1]] === undefined)
        throw Error('Unexpected weekly permit cell')
      r[col] = strings[+v[1]]
    }
    if (Object.keys(r).join('') !== 'ABCDEFGHIJKLM') throw Error('Incomplete weekly permit row')
    if (count === 1) {
      if (Object.values(r).join('|') !== 'Permit Number|PERMITTYPE|PERMITSUBTYPE|DESCRIPTION|STATUS|APPLIED|APPROVED|ISSUED|FINALED|CONTRACTOR_NAME|SITE_ADDR|SITE_APN|SITE_CITY')
        throw invalidSourceRecord;
      continue
    }
    if (!/^\d{7,}$/.test(r.A) || seen.has(r.A)) throw Error('Missing or duplicate permit number')
    seen.add(r.A)
    // The weekly reports are grouped by APPLIED. Status alone can also
    // say ISSUED for a parcel research request without an issuance date.
    if (!r.H || !['ISSUED','FINALED'].includes(r.E) || !category(r)) continue
    const applied = usDate(r.F), issued = usDate(r.H)
    if (issued < applied || (r.I && usDate(r.I) < issued) || (r.E === 'FINALED') !== !!r.I)
      throw Error('Conflicting permit dates')
    rows.push({ permit_number: r.A, applied, issued, fields: r })
  }
  if (count < 2 || count !== (xml.match(/<row\b/g) || []).length) throw invalidSourceRecord;
  return rows
}
function address(line, town = null) {
  const invalid = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|UNSPECIFIED|VACANT|PLACEHOLDER|DUMMY|INVALID|PENDING|NOT ASSIGNED|NOT APPLICABLE|UNDEVELOPED|NO NAME|NON SITUS|REDACTED|CONFIDENTIAL|N A|NOT AVAILABLE|UNK|NA|UNDETERMINED|PRIVATE ROAD|PO BOX)\b|^X+$/
  const street = String(line ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
  if (invalid.test(street) || (town !== null && (!/^[A-Z][A-Z '-]*$/.test(town) || invalid.test(town))))
    throw invalidSourceRecord;
  const unit = /(?:,? +)(?:#\s*|(?:APT|UNIT|STE|SUITE|SPACE|SPC) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(street)
  const building = / (?:BLDG|BUILDING) ([A-Z0-9-]+)$/.exec(street)
  const secondary = unit || building
  const parts = (secondary ? street.slice(0, secondary.index) : street).split(' ')
  const number = parts.shift()
  const dir = /^(?:[NS][EW]?|[EW])$/
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
  const suffixes = 'Rd Dr Ave St Way Ct Cir Ln Ter Trl Pl Blvd Pkwy Loop Hwy Aly Plz Pass Run Path Sq'.split(' ')
  const suffix = suffixes.find(x => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  const route = /^(?:STATE )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
      !/[A-Z]/.test(name) || parts.some(s => dir.test(s)) || invalid.test(name) ||
      /\b(?:APT|UNIT|STE|SUITE|SPC|SPACE|BLDG|FLOOR|LOT|BOX|APARTMENT|BUILDING|TRLR)\b/.test(name) ||
      (!route && (!suffix || /\b(?:RD|ST|DR|AVE|LN|CT) \d/.test(name))) ||
      (secondary && (/^0+$/.test(secondary[1]) || invalid.test(secondary[1]))))
    throw invalidSourceRecord;
  return { street_number: number, street_pre_directional_text: pre, street_name: name,
    street_suffix_type: suffix ?? null, street_post_directional_text: post,
    unit_identifier: building ? building[0].trim() : unit?.[1] ?? null, route_number: route?.[1] ?? null,
    city_name: town, postal_code: null, plus_four_postal_code: null,
    county_name: 'El Dorado', state_code: 'CA', country_code: 'US' }
}
function improvement({ permit_number, applied, issued, fields: r }) {
  const type = category(r)
  const permit = { permit_number, application_received_date: applied, permit_issue_date: issued,
    improvement_type: type, improvement_status: r.I ? 'Completed' : 'Permitted',
    contractor_type: null, completion_date: null }
  if (r.I) permit.permit_close_date = usDate(r.I)
  const work = r.D.toUpperCase()
  if (type === 'Demolition') permit.improvement_action = 'Remove'
  else if (type === 'BuildingAddition') permit.improvement_action = 'Addition'
  else if (/\bOVERLAY(?:ING)?\b/.test(work)) permit.improvement_action = 'Alteration'
  else if (/ROOF REPLACEMENT/.test(r.B + ' ' + r.C) ||
      /\b(?:REPLACE(?:MENT)?|CHANGE OUT|CHANGEOUT|C\/O|R\/R)\b/.test(work)) permit.improvement_action = 'Replacement'
  else if (/\bREPAIR\b/.test(work)) permit.improvement_action = 'Repair'
  else if (/\bREMODEL|UPGRADE\b/.test(work)) permit.improvement_action = 'Alteration'
  else if (/^INSTALL\b|\bNEW\b/.test(work)) permit.improvement_action = 'New'
  if (/^(?:OWNER BUILDER|OWNER-BUILDER)$/.test(r.J)) permit.is_owner_builder = true
  return permit
}

function siteAddress(r) {
  const site = address(r.K, r.M || null)
  // A permit reference or equipment count is not a unit. Require explicit
  // apartment/suite references to agree with the printed site line.
  for (const m of r.D.toUpperCase().matchAll(/\b(?:APT|APARTMENT|SUITE|STE|UNIT)\s+#?([A-Z0-9-]*\d[A-Z0-9-]*)\b/g))
    if (site.unit_identifier !== m[1]) throw invalidSourceRecord;
  for (const m of r.D.toUpperCase().matchAll(/\b(?:BLDG|BUILDING)\s+#?([A-Z0-9-]*\d[A-Z0-9-]*)\b/g))
    if (!site.unit_identifier?.endsWith(' ' + m[1])) throw invalidSourceRecord;
  return site
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  if (caps.length !== 1) throw Error('Expected one county workbook')
  const { name, request } = caps[0]
  const key = /^(\d{7,})-(\d{4}-\d\d-\d\d)-(\d{4}-\d\d-\d\d)$/.exec(name)
  if (!key || request.method !== 'GET' || !request.url.startsWith(publisher) ||
      !pathPattern.test(request.url.slice(publisher.length)) || Object.keys(request.multiValueQueryString || {}).length)
    throw Error('Unexpected weekly report')
  const row = permits(await readCaptureBytes(name)).find(r => r.permit_number === key[1])
  if (!row || row.applied !== key[2] || row.issued !== key[3]) throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + type })
  const entity = async (type, data) => {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents[name])
  const r = row.fields
  await entity('property_improvement', improvement(row))
  await entity('normalized_address', siteAddress(r))
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await entity('file', { name: request.url.split('/').at(-1), original_url: request.url })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // Scope of the permitted roofing work, not an installation date.
  if (category(r) === 'Roofing' && /\b(?:OVERLAYING|INSTALL(?:ING)?) TPO\b/i.test(r.D)) {
    const roof = {
      architectural_style_type: null, attachment_type: null, exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null, exterior_wall_condition: null, exterior_wall_insulation_type: null,
      flooring_material_primary: null, flooring_material_secondary: null, subfloor_material: null,
      flooring_condition: null, interior_wall_structure_material: null, interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null, interior_wall_finish_primary: null, interior_wall_finish_secondary: null,
      interior_wall_condition: null, roof_covering_material: null, roof_underlayment_type: null,
      roof_structure_material: null, roof_design_type: null, roof_condition: null,
      roof_age_years: null, gutters_material: null, gutters_condition: null,
      roof_material_type: null, foundation_type: null, foundation_material: null,
      foundation_waterproofing: null, foundation_condition: null, ceiling_structure_material: null,
      ceiling_surface_material: null, ceiling_insulation_type: null, ceiling_height_average: null,
      ceiling_condition: null, exterior_door_material: null, interior_door_material: null,
      window_frame_material: null, window_glazing_type: null, window_operation_type: null,
      window_screen_material: null, primary_framing_material: null, secondary_framing_material: null,
      structural_damage_indicators: null,
    }
    roof.roof_covering_material = 'TPO Membrane'
    await entity('structure', roof)
    await link('property_improvement_has_structure', 'property_improvement', 'structure')
  }
  if (r.L && !/^0+$/.test(r.L)) {
    if (!/^\d{9}$/.test(r.L)) throw Error('Ambiguous site parcel')
    await entity('parcel', { parcel_identifier: r.L })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  if (/\b(?:INC|LLC|CORP|COMPANY|CONSTRUCTION|ROOFING|ELECTRIC|ELECTRICAL|MECHANICAL|PLUMBING|HEATING|AIR CONDITIONING|SOLAR|ENERGY|HVAC)\b/i.test(r.J)) {
    await entity('company', { name: r.J, sunbiz_document_number: null })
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
