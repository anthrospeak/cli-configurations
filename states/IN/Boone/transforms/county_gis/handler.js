// The assessor emits text PDFs with direct-length zlib page streams. Decode
// those streams only, skipping JPEGs, drawing images and embedded fonts.
// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if (bytes[0] !== 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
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
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized assessor page')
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

function pages(bytes) {
  const pdf = binary(bytes),
    result = []
  // The desktop report uses a tiny recurring JPEG for a checked option.
  // Object numbers change by report. Match the image itself and ignore
  // unknown artwork, rather than interpreting every printed legend as true.
  const marked = new Set()
  for (const m of pdf.matchAll(
    /(\d+) 0 obj\s*<<[^>]*\/Subtype \/Image[^>]*\/Width 59 \/Height 59 \/Length (\d+) >>\s*stream\r?\n/g,
  )) {
    let hash = 2166136261
    for (const byte of bytes.slice(m.index + m[0].length, m.index + m[0].length + +m[2]))
      hash = Math.imul(hash ^ byte, 16777619)
    if (hash >>> 0 === 0xc73da549) marked.add(m[1])
  }
  const streams = /<<\s*\/Length\s+(\d+)\s*\/Filter\s*\/FlateDecode\s*>>\s*stream\r?\n/g
  for (const m of pdf.matchAll(streams)) {
    const start = m.index + m[0].length
    if (+m[1] < 130) continue // header/footer wrappers
    const text = inflate(bytes.slice(start, start + Number(m[1])))
    const cells = []
    for (const t of text.matchAll(/(?:([\d.]+) ([\d.]+) Td )?\(((?:\\.|[^\\()])*)\)\s*Tj/g)) {
      const value = t[3].replace(/\\([()\\])/g, '$1').trim()
      if (value) cells.push({ x: +t[1], y: +t[2], value })
    }
    cells.checked = []
    for (const image of text.matchAll(/([\d.]+) ([\d.]+) cm \/Im(\d+) Do/g)) {
      if (marked.has(image[3])) cells.checked.push({ x: +image[1], y: +image[2] })
    }
    result.push(cells)
  }
  if (!result.length || result.length !== (pdf.match(/\/Type\s*\/Page\b/g) || []).length)
    throw Error('Incomplete assessor PDF')
  return result
}

const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IN (4[67]\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    bad.test(place[1]) ||
    /\b(?:UNKNOWN|TBD|UNASSIGNED|NONE|NULL)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO ADDRESS|NOT ASSIGNED|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Boone',
    country_code: 'US',
    route_number: null,
  }
}
const endpoint = 'https://gis.boonein.com/gisprc.prtfr'
const pinPattern = /^(?!000-)\d{3}-\d{5}-\d{2}$/
const at = (page, y, left, right, tol = 1.4) =>
  page
    .filter((c) => Math.abs(c.y - y) < tol && c.x >= left && c.x < right)
    .sort((u, v) => u.x - v.x)
    .map((c) => c.value)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
const lines = (p, left, right, bottom, top) =>
  p
    .filter((c) => c.x >= left && c.x < right && c.y >= bottom && c.y < top)
    .sort((a, b) => (Math.abs(a.y - b.y) < 1 ? a.x - b.x : b.y - a.y))
    .map((c) => c.value)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()

function readCard(bytes, pin) {
  const card = pages(bytes)
  const [front, b] = card
  if (
    card.length !== 2 ||
    card.some(
      (p, i) =>
        !p.some((c) => c.value === 'Page ' + (i + 1) + ' of 2') ||
        !p.some((c) => c.value === 'INDIANA PROPERTY RECORD CARD') ||
        p.filter((c) => pinPattern.test(c.value) && c.value !== pin).length ||
        !p.some((c) => c.value === 'Card 1'),
    ) ||
    at(front, 587, 0, 189) !== pin ||
    at(b, 578, 311, 414) !== pin ||
    at(front, 578, 70, 189) !== 'BOONE, IN' ||
    at(front, 596, 620, 652) !== '2026' ||
    at(front, 477, 0, 189) !== 'Property Address' ||
    at(front, 524, 0, 70) !== 'Alt Parcel' ||
    front.filter((c) => c.value === 'Property Address').length !== 1
  )
    throw invalidSourceRecord;
  const id = at(front, 524, 70, 189)
  if (!/^06-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id)) throw invalidSourceRecord;
  // Only read the left Property Address block. The center column belongs to the owner.
  const street = at(front, 467, 0, 189),
    second = at(front, 458, 0, 189),
    third = at(front, 449, 0, 189)
  if (
    (third && !/^(?:UNIT |APT |STE |SUITE |# ?)\w[\w-]*$/.test(second)) ||
    lines(front, 0, 189, 412, 447) ||
    lines(front, 0, 189, 412, 474) !== [street, second, third].filter(Boolean).join(' ')
  )
    throw invalidSourceRecord;
  const site = address(street, third ? second : '', (third || second).replace(', IN ', ' IN '))
  const code = at(front, 515, 70, 189),
    subclass = at(front, 346, 190, 450)
  const kind = { 500: 'LandParcel', 510: 'SingleFamily', 550: 'Condominium' }[code]
  if (!kind || !subclass.endsWith('-' + code) || (code === '550' && !site.unit_identifier))
    throw invalidSourceRecord;
  const legal = lines(front, 190, 396, 361, 436)
  const dwelling = b.filter((c) => c.value === 'Dwelling' && c.x >= 249 && c.x < 300)
  if (dwelling.length !== (code === '500' ? 0 : 1)) throw Error('Unexpected dwelling count')
  return { id, site, front, b, kind, legal, y: dwelling[0]?.y }
}
function transfers(front) {
  const rows = front.filter((c) => c.x >= 396 && c.x < 451 && c.y > 475 && c.y < 585)
  if (
    at(front, 596, 396, 590) !== 'Transfer of Ownership' ||
    at(front, 587, 396, 451) !== 'Date' ||
    front.filter((c) => c.x >= 740 && c.x < 790 && c.y > 475 && c.y < 585).length !== rows.length
  )
    throw invalidSourceRecord;
  const flagged = front.some(
    (c) =>
      /\b(?:multi[- ]?(?:parcel|lot)|multiple parcels?|parcels|combined sale|package sale|sold with|bulk sale|lots|bundle|assemblage)\b/i.test(
        c.value,
      ) && !(c.x < 189 && c.y > 480),
  )
  return rows.map((c) => {
    const match = /^([A-Z][a-z]{2}) (\d{2}), (\d{4})$/.exec(c.value)
    if (!match) throw Error('Unrecognized ownership date')
    const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(match[1]) + 1
    const date = match[3] + '-' + String(month).padStart(2, '0') + '-' + match[2]
    if (
      !month ||
      date < '1800-01-01' ||
      date > '2026-12-31' ||
      ['1899-12-30', '1900-01-01'].includes(date) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw invalidSourceRecord;
    const price = at(front, c.y, 677, 740),
      type = at(front, c.y, 740, 790)
    if (!/^\d[\d,]*\.\d\d$/.test(price) || !type || !/^[YN]$/.test(at(front, c.y, 650, 677)))
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    // Preserve non-qualified transfers. Split and combined consideration is unallocated.
    if (!flagged && type === 'Straight' && numeric(price) > 0)
      sale.purchase_price_amount = numeric(price)
    const grantor = at(front, c.y, 451, 650, 2).replace(/ - [A-Z][a-z]{2} \d{2}, \d{4}$/, '')
    return { sale, grantor }
  })
}
const blank = (keys) => Object.fromEntries(keys.split(' ').map((k) => [k, null]))
function numeric(text) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text))
    throw Error('Expected a numeric cell, got ' + text)
  return Number(text.replace(/,/g, ''))
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [cap] = input.captures.captures
  const request = cap?.request,
    q = request?.multiValueQueryString,
    pin = q?.parcel?.[0]
  if (
    input.captures.captures.length !== 1 ||
    cap.name !== 'card' ||
    request?.url !== endpoint ||
    request.method !== 'GET' ||
    request.body != null ||
    !pinPattern.test(pin) ||
    Object.keys(q).sort().join() !== 'parcel,year' ||
    JSON.stringify(q.parcel) !== JSON.stringify([pin]) ||
    JSON.stringify(q.year) !== '["2026"]'
  )
    throw invalidSourceRecord;
  const { id, site, front, b, kind, legal, y } = readCard(readCaptureBytes('card'), pin)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function add(type, data, key = type, edge = type) {
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    if (edge) await link('property_has_' + edge, 'property', key)
    return key
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.card,
  )
  const property = {
    parcel_identifier: id,
    property_type: kind,
    property_usage_type: 'Residential',
    property_legal_description_text: legal || null,
  }
  const lotMatch = /^(.+?) LOT (\d+[A-Z]?)$/.exec(legal)
  if (lotMatch) property.subdivision = lotMatch[1].replace(/ SEC(?:TION)? [A-Z0-9.-]+$/, '')
  if (kind === 'Condominium') property.ownership_estate_type = 'Condominium'
  if (kind === 'LandParcel') property.build_status = 'VacantLand'
  const col = (lo, hi) => at(b, y, lo, hi, 0.3)
  const floors = []
  if (y !== undefined) {
    if (b.checked.some((c) => Math.abs(c.x - 23) < 2 && Math.abs(c.y - 539) < 3))
      property.structure_form = 'TownhouseRowhouse'
    const built = numeric(col(360, 380)),
      effective = numeric(col(381, 405))
    if (
      !Number.isInteger(built) ||
      built < 1700 ||
      built > 2026 ||
      !Number.isInteger(effective) ||
      effective < 1700 ||
      effective > 2026
    )
      throw Error('Inconsistent dwelling years')
    property.property_structure_built_year = built
    property.property_effective_built_year = effective
    if (col(660, 686) === '100') property.build_status = 'Improved'
    if (kind === 'SingleFamily') property.number_of_units = 1
    for (const c of b.filter(
      (c) =>
        c.x >= 125 &&
        c.x < 160 &&
        c.y > 450 &&
        c.y < 529 &&
        /^(?:\d\.\d{2}|\.(?:50|75)|Basement|Attic)$/.test(c.value),
    )) {
      const base = at(b, c.y, 94, 125),
        fin = at(b, c.y, 169, 210)
      if (!fin) continue
      const size = numeric(base),
        finished = numeric(fin)
      if (finished > size || !Number.isSafeInteger(finished) || !Number.isSafeInteger(size))
        throw Error('Conflicting floor area')
      floors.push({ label: c.value, size, finished })
    }
    const living = floors.filter((r) => r.label !== 'Basement').reduce((s, r) => s + r.finished, 0)
    if (living > 0) property.livable_floor_area = String(living)
    const air = at(b, 297, 104, 130)
    if (
      air &&
      numeric(air) > 0 &&
      numeric(air) <= living &&
      at(b, 297, 130, 205).startsWith('Air Conditioning')
    )
      property.area_under_air = String(numeric(air))
  }
  await add('property', property, 'property', null)
  await add('normalized_address', site, 'normalized_address', 'address')
  if (lotMatch)
    await add('location', { township: null, range: null, section: null, block: null, lot: lotMatch[2] })
  await add('file', {
    name: 'Boone County 2026 property record card ' + pin,
    file_format: 'pdf',
    original_url: endpoint + '?year=2026&parcel=' + pin,
  })
  if (
    at(front, 461, 396, 490) !== 'Assessment Year' ||
    at(front, 416, 490, 596) !== 'Total Land' ||
    at(front, 379, 490, 596) !== 'Total Imp' ||
    at(front, 362, 430, 596) !== 'Total Assessed Value:'
  )
    throw invalidSourceRecord;
  for (let i = 0; i < 3; i++) {
    const cell = (row) => numeric(at(front, row, 598 + i * 66, 664 + i * 66))
    const tax = {
      tax_year: cell(460),
      property_land_amount: cell(416),
      property_building_amount: cell(379),
      property_assessed_value_amount: cell(362),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (
      tax.tax_year !== 2026 - i ||
      tax.property_land_amount + tax.property_building_amount !== tax.property_assessed_value_amount ||
      cell(443) + cell(434) + cell(425) !== tax.property_land_amount ||
      cell(406) + cell(397) + cell(388) !== tax.property_building_amount
    )
      throw invalidSourceRecord;
    if (!i && y !== undefined) {
      tax.building_replacement_cost_amount = numeric(col(576, 615))
      tax.building_depreciated_value_amount = numeric(col(636, 661))
    }
    const key = await add('tax', tax, 'tax_' + tax.tax_year)
  }
  await add('parcel', { parcel_identifier: id })
  const acre = front.find((c) => c.value === 'Total Acreage')
  if (!acre) throw Error('Missing acreage')
  const acres = numeric(at(front, acre.y, 390, 455))
  if (acres > 0) {
    const lot = {
      ...blank(
        'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
      ),
      lot_size_acre: acres,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    }
    const fronts = front.filter((c) => c.x > 270 && c.x < 310 && /^F-/.test(c.value))
    if (fronts.length === 1) {
      const feet = Number(at(front, fronts[0].y, 310, 350, 2))
      if (Number.isSafeInteger(feet) && feet > 0) lot.lot_length_feet = feet
    }
    await add('lot', lot)
  }
  const tick = (page, x, y) => page.checked.some((c) => Math.abs(c.x - x) < 2.5 && Math.abs(c.y - y) < 3)
  const utility = blank(
    'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
  )
  if (tick(front, 54, 396)) utility.water_source_type = 'Public'
  if (tick(front, 54, 387)) utility.sewer_type = 'Public'
  if (y !== undefined) {
    const structure = blank(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    )
    const stories = Number(at(b, 581, 91, 122, 2))
    if (stories > 0) structure.number_of_stories = stories
    const improvements = b.filter((c) => c.x >= 249 && c.x < 300 && c.y <= 251 && c.y >= 46)
    const buildingUses = ['Dwelling', 'Utility Shed', 'Main Garage', 'Garage']
    if (
      improvements.length &&
      improvements.every(
        (c) =>
          buildingUses.includes(c.value) &&
          (c.value === 'Dwelling' || at(b, c.y, 558, 578, 0.3) === '1'),
      )
    )
      structure.number_of_buildings = improvements.length
    if (col(313, 343) === 'Brick') structure.exterior_wall_material_primary = 'Brick'
    if (tick(b, 90, 430)) structure.roof_material_type = 'Shingle'
    if (tick(b, 200, 549)) structure.foundation_type = 'Full Basement'
    else if ([558, 567, 576].some((h) => tick(b, 200, h))) structure.foundation_type = 'Partial Basement'
    else if (tick(b, 235, 549)) structure.foundation_type = 'Crawl Space'
    if (tick(b, 85, 139)) utility.heating_system_type = 'Central'
    if (tick(b, 85, 120)) utility.heating_system_type = 'HeatPump'
    if (tick(b, 85, 95)) utility.cooling_system_type = 'CentralAir'
    const fixtures = Number(at(b, 35, 85, 105, 2))
    if (fixtures > 0 && Number.isInteger(fixtures)) utility.plumbing_fixture_count = fixtures
    // A level with an explicit full Fin.Liv.Area supports finished status.
    // A partial or blank value and the room counts cannot establish this boolean.

    let floor = 0
    for (const { label, size, finished } of floors) {
      if (label === '1.00') structure.finished_base_area = finished
      else if (+label > 1 || label === '.50' || label === '.75')
        structure.finished_upper_story_area = (structure.finished_upper_story_area || 0) + finished
      if (label === 'Basement') structure.finished_basement_area = finished
      if (finished !== size || !finished) continue
      const type = ['Attic', 'Basement'].includes(label) ? label : 'Floor'
      const layout = {
        ...blank(
          'space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality',
        ),
        space_type: type,
        space_type_index: type === 'Floor' ? String(++floor) : '1',
        is_exterior: false,
        is_finished: true,
        size_square_feet: size,
        livable_area_sq_ft: finished,
      }
      if (type === 'Floor') {
        if (label === '.50') layout.story_type = 'Half Story'
        if (label === '.75') layout.story_type = 'Three-Quarter Story'
        layout.floor_level = ['1st Floor', '2nd Floor', '3rd Floor', '4th Floor'][+label - 1] || null
        const x = +label === 1 ? 62 : +label === 2 ? 76 : null
        if (x) {
          const materials = [
            [350, 'Wood'],
            [341, 'Parquet'],
            [332, 'Tile'],
            [323, 'Carpet'],
            [314, 'Linoleum'],
          ]
            .filter(([h]) => tick(b, x, h))
            .map(([, name]) => name)
          if (materials.length === 1 && materials[0] !== 'Parquet')
            layout.flooring_material_type = materials[0]
        }
      }
      await add('layout', layout, 'layout_' + type.toLowerCase() + '_' + layout.space_type_index)
    }
    if (Object.values(structure).some((v) => v !== null)) await add('structure', structure)
  }
  if (Object.values(utility).some((v) => v !== null)) await add('utility', utility)
  let mailing,
    partyIndex = 0
  async function party(name, sale) {
    if (
      !name ||
      (/\b(?:UNKNOWN|TRUST|ESTATE|SELLER|UNAVAILABLE|ET AL|ET UX|HEIRS|TRUSTEE|BANK|LIVING|INVESTMENTS|HOMES|DEPARTMENT)\b/.test(
        name,
      ) &&
        !/\b(?:LLC|INC|CORPORATION|LTD)$/.test(name))
    )
      return
    const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
    const entries = []
    if (/^[A-Z0-9 '.-]+ (?:LLC|INC|CORPORATION|LTD)$/.test(name)) {
      entries.push(['company', { name, sunbiz_document_number: null }])
    } else {
      // Additional names may be given-name first or lack a surname.
      const part = name.split(' & ')[0].replace(/ ([A-Z])\.$/, ' $1')
      const m = /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: ([A-Z]+))?$/.exec(part)
      if (m && !/^(?:JR|SR|III|IV)$/.test(m[3])) {
        entries.push([
          'person',
          {
            ...blank(
              'birth_date first_name last_name middle_name prefix_name suffix_name us_citizenship_status veteran_status',
            ),
            first_name: title(m[2]),
            last_name: title(m[1]),
            middle_name: m[3] ? title(m[3]) : null,
          },
        ])
      }
    }
    for (const [type, data] of entries) {
      const ref = await add(type, data, type + '_' + ++partyIndex, null)
      if (sale) {
        await link('sales_history_has_' + type, sale, ref)
        continue
      }
      await link(type + '_has_property', ref, 'property')
      if (!mailing) {
        const line = at(front, 524, 190, 395)
        const region = at(front, 515, 190, 395).replace(', IN ', ' IN ')
        let destination
        try {
          destination = address(line, '', region)
        } catch {
          continue
        }
        mailing = await add('normalized_address', destination, 'normalized_address_mailing', null)
      }
      await link(type + '_has_mailing_address', ref, mailing)
    }
  }
  const owners = lines(front, 190, 396, 540, 585).replace(
    / (?:TENANTS BY THE ENTIRETY|JOINT TENANTS WITH RIGHTS OF SURVIVORSHIP)$/,
    '',
  )
  await party(owners)

  const history = transfers(front).sort((a, b) =>
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date),
  )

  for (const [i, { sale, grantor }] of history.entries()) {
    const key = await add('sales_history', sale, 'sales_history_' + (i + 1), 'sales_history')
    await party(grantor, key)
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
