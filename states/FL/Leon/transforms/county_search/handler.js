// Only use the populated building sheet. The report does not establish a total building count.
function buildingSheet(rows) {
  if (!rows.length) return {}
  if (rows.length !== 1) throw invalidSourceRecord;
  const page = rows[0]
  function at(x, y) {
    const fields = page.filter((c) => Math.abs(c.x - x) < 2 && Math.abs(c.y - y) < 3)
    if (fields.length !== 1) throw Error('Missing or duplicate building field')
    return fields[0].value
  }
  const field = (label) => {
    const matches = page.filter((c) => c.value === label && Math.abs(c.x - 38) < 2)
    if (matches.length > 1) throw Error('Duplicate building label')
    return matches.length ? at(115, matches[0].y) : null
  }
  const year = Number(at(236, 84)),
    heated = Number(at(334, 84).replaceAll(',', ''))
  if (
    !Number.isInteger(year) ||
    year < 1700 ||
    year > Number(field('Tax Year')) ||
    !Number.isInteger(heated) ||
    heated < 1
  )
    throw invalidSourceRecord;
  const stories = Number(field('Stories'))
  const areas = page
    .filter((c) => Math.abs(c.x - 339) < 2)
    .map((c) => {
      const size = Number(at(547, c.y).replaceAll(',', ''))
      if (!Number.isInteger(size) || size <= 0) throw Error('Invalid measurement')
      return { label: c.value, size }
    })
  return {
    year,
    heated,
    stories: stories > 0 ? stories : undefined,
    areas,
    wall: field('Exterior Wall'),
    frame: field('Roof Frame'),
    cover: field('Roof Cover'),
  }
}
function street(s) {
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (AV|AVE|BLVD|BND|CIR|CRES|CT|CV|DR|HWY|LN|LOOP|PATH|PKWY|PL|PT|RD|RUN|ST|TER|TRCE|TRL|WAY|XING|WALK|PASS|SQ|GLN|LNDG|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
      s,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:X+|0+|NA|TBA|TBD|NONE|NULL|UNK|TEST|PRIVATE|PENDING|NO STREET|NO NAME|NO ADDRESS|NO CITY|NOT AVAILABLE|UNKNOWN|UNAVAILABLE|UNDETERMINED|UNASSIGNED|UNNAMED|NOT ASSIGNED|CONFIDENTIAL|MASKED|EXEMPT|VACANT|REDACTED|WITHHELD|UNIT|APT|STE|SUITE|PO BOX|MULTIPLE|INVALID|MISSING|NOT PROVIDED|UNLISTED|UNDEFINED|NOT APPLICABLE|NOT KNOWN|NO SITUS|NO LOCATION|ADDRESS|NONAME|TO BE ASSIGNED|UNDEVELOPED|UNDISCLOSED|UNIDENTIFIED)\b/.test(
      [m[3], m[6]].join(' '),
    ) ||
    /\b(?:ST|RD|DR|CT|BLVD|AVE|LN|WAY|PL) \d|\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(m[3]) ||
    (m[6] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(m[6]))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4] === 'AV' ? 'Ave' : m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'FL',
    county_name: 'Leon',
    country_code: 'US',
    route_number: null,
  }
}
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
    if (out.length >= 262144 || c === undefined) throw Error('Invalid or oversized statement page')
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

// LCPA's parcel printout uses a fixed letter-size background with a separate
// deflated foreground for populated fields. Reject changed or repeated summaries.
function reportFields(bytes) {
  if (bytes.length > 16000000) throw Error('Oversized parcel printout')
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !/%%EOF\s*$/.test(pdf)) throw Error('Incomplete parcel printout')
  const summaries = [],
    buildings = []
  for (const m of pdf.matchAll(
    /\d+ 0 obj\s*<<\s*\/Filter \/FlateDecode\s*\/Length (\d+)\s*>>\s*stream\r?\n/g,
  )) {
    const start = m.index + m[0].length,
      size = Number(m[1])
    if (size < 100 || size > 65536) continue
    if (!/^\r?\nendstream/.test(pdf.slice(start + size, start + size + 20)))
      throw Error('Invalid printout stream')
    const text = inflate(Uint8Array.from(bytes.subarray(start, start + size)))
    const isSummary = text.includes("(Leon County)'")
    if (!isSummary && !text.includes("(Tax Year)'")) continue
    const cells = []
    for (const item of text.matchAll(
      /1\.00 \.00 \.00 1\.00 ([\d.]+) -([\d.]+) +Tm\s*(?:[.\d-]+ [.\d-]+ Td\s*)?\(([^\r\n]*)\)'/g,
    )) {
      const value = item[3].replace(/\\([()\\])/g, '$1').trim()
      if (value) cells.push({ x: +item[1], y: +item[2], value })
    }
    if (isSummary) summaries.push(cells)
    else buildings.push(cells)
  }
  if (summaries.length !== 1) throw Error('Missing or ambiguous Leon parcel summary')
  const cells = summaries[0]
  function column(x, lo, hi) {
    return cells
      .filter((c) => Math.abs(c.x - x) < 1.5 && c.y >= lo && c.y <= hi)
      .sort((a, b) => a.y - b.y)
  }
  function one(x, lo, hi) {
    const values = column(x, lo, hi)
    if (values.length !== 1) throw Error('Missing or ambiguous parcel field at ' + x + '/' + lo)
    return values[0].value
  }
  const id = one(39, 105, 128)
  if (!/^(?!0+$)\d{6}[ A-Z0-9]{6}[A-Z0-9]$/.test(id)) throw invalidSourceRecord;
  const site = street(one(308, 105, 129).replace(/\s+/g, ' '))
  const use = one(308, 140, 174)
  if (!/^\d{4} - /.test(use) || (/^04/.test(use) && !site.unit_identifier))
    throw invalidSourceRecord;
  return { id, site, use, column, one, cells, building: buildingSheet(buildings) }
}
function amount(text) {
  if (!/^\$(?:0|[1-9]\d{0,2}(?:,\d{3})*)(?:\.\d{2})?$/.test(text))
    throw Error('Invalid printout currency')
  return Number(text.slice(1).replaceAll(',', ''))
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const { id, site, use, column, one, cells, building } = reportFields(readCaptureBytes('report'))
  const url = 'https://search.leonpa.gov/Property/DetailsPdf/' + encodeURIComponent(id)
  const captures = input.captures.captures,
    request = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'report' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    Object.keys(request).length !== 2 ||
    input.captures.sourceUrl !== url ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id)
  )
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.report,
  )
  await emit('normalized_address', site)
  // Only Location establishes situs. The other street and locality belong to the owner.
  const legal =
    column(308, 180, 237)
      .map((c) => c.value)
      .join(' ') || null
  const subdivision =
    column(39, 242, 270)
      .map((c) => c.value)
      .join(' ') || undefined
  const code = use.slice(0, 4)
  const type = {
    '0100': 'SingleFamily',
    '0200': 'MobileHome',
    '0400': 'Condominium',
    '0000': 'VacantLand',
    '0700': 'MiscellaneousResidential',
  }[code]
  await emit('property', {
    parcel_identifier: id,
    property_type: type || 'LandParcel',
    property_structure_built_year: building.year,
    area_under_air: building.heated ? String(building.heated) : undefined,
    build_status: building.year ? 'Improved' : code === '0000' ? 'VacantLand' : undefined,
    property_legal_description_text: legal,
    subdivision: subdivision === 'UNPLATTED LAND' ? undefined : subdivision,
    property_usage_type: type ? 'Residential' : undefined,
    structure_form: code === '0200' ? 'MobileHome' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  const section = legal?.match(/^(?:SECTION )?(\d{1,2}) T?(\d{1,2}[NS]) R?(\d{1,2}[EW])\b/)
  const lot = legal?.match(/\bLOT ([A-Z0-9]+)\b(?![-,]| AND )/)?.[1] || null
  const block = legal?.match(/\bBLOCK ([A-Z0-9]+)\b(?![-,]| AND )/)?.[1] || null
  if (section || lot || block) {
    await emit('location', {
      section: section?.[1] || null,
      township: section?.[2] || null,
      range: section?.[3] || null,
      lot,
      block,
    })
    await link('property_has_location', 'property', 'location')
  }
  async function file(ref) {
    await emit('file', { name: 'Leon Parcel Details ' + id + ' ' + ref, original_url: url })
    await link('property_has_file', 'property', 'file')
  }
  function table(xs, lo, hi) {
    const rows = column(xs[0], lo, hi)
    if (!rows.length || cells.filter((c) => c.y >= lo && c.y <= hi).length !== xs.length * rows.length)
      throw invalidSourceRecord;
    return rows.map(({ y }) => xs.map((x) => one(x, y - 3, y + 3)))
  }
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const acreage = Number(one(39, 275, 305))
  if (!Number.isFinite(acreage) || acreage < 0) throw Error('Invalid acreage')
  if (acreage) {
    const land = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    land.lot_size_acre = acreage
    land.lot_type = acreage > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', land)
    await link('property_has_lot', 'property', 'lot')
  }
  const ownerRows = column(39, 140, 173).map((c) => c.value)
  const mailLines = column(39, 180, 237).map((c) => c.value)
  const locality =
    mailLines.length === 2 && /^([A-Z '-]+) FL (3[2-4]\d\d\d)(?:-(\d{4}))?$/.exec(mailLines[1])
  let mail
  if (locality) {
    try {
      const { county_name, ...line } = street(mailLines[0])
      mail = {
        ...line,
        city_name: locality[1],
        postal_code: locality[2],
        plus_four_postal_code: locality[3] || null,
      }
    } catch {
      /* Leave unsupported mailing formats in the report. */
    }
  }
  const title = (s) => s[0] + s.slice(1).toLowerCase()
  let linkedMail = false
  for (const [index, name] of ownerRows.entries()) {
    const person = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]+))?$/.exec(name)
    if (
      !person ||
      /\b(UNKNOWN|CONFIDENTIAL|EXEMPT|REDACTED|REVOCABLE|TRUST|TRUSTEE|LLC|BANK|COMPANY|CORP|INC|HOLDINGS|PARTNERS|ESTATE|HEIRS|GROUP|AND|OR|ET|AL|JR|SR|II|III|IV|COUNTY|PUBLIC|CITY|STATE|UNIVERSITY|FAMILY|HOMES|INVESTMENTS|PROPERTIES|ASSOCIATION|REALTY|LAND|CHURCH|SCHOOL|DEVELOPMENT|FOUNDATION|FLORIDA)\b/.test(
        name,
      )
    )
      continue
    const party = 'person_' + (index + 1)
    await emit(
      'person',
      {
        last_name: title(person[1]),
        first_name: title(person[2]),
        middle_name: person[3] ? title(person[3]) : null,
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        veteran_status: null,
        us_citizenship_status: null,
      },
      party,
    )
    await link('person_has_property', party, 'property')
    // LCPA provides a single mailing block without individual co-owner designations.
    if (mail && index === 0 && !linkedMail) {
      await emit('normalized_address', mail, 'normalized_address_mail')
      await link('person_has_mailing_address', party, 'normalized_address_mail')
      linkedMail = true
    }
  }
  if (building.year) {
    const structure = {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    }
    structure.number_of_stories = building.stories
    if (building.frame === 'Wood Framed/Truss') structure.roof_structure_material = 'Wood Truss'
    if (building.cover === 'Composition Shingle') structure.roof_material_type = 'Composition'
    if (building.wall === 'Common Brick Const') structure.exterior_wall_material_primary = 'Brick'
    const upper = building.areas.filter((a) => a.label === 'Upper Story Finished')
    if (upper.length) structure.finished_upper_story_area = upper.reduce((s, a) => s + a.size, 0)
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
    // Layout requires explicit finish and interior/exterior evidence.
    const indexes = {}
    for (const [i, { label, size }] of building.areas.entries()) {
      const spec = {
        'Open Porch Finish': ['Open Porch', true],
        'Open Porch Unfin': ['Open Porch', false],
        'Screen Porch Fin': ['Screened Porch', true],
        'Carport Finished': ['Carport', true],
      }[label]
      if (!spec) continue
      const [space, finished] = spec,
        key = 'layout_' + (i + 1)
      const layout = {
        space_type: null,
        space_type_index: null,
        flooring_material_type: null,
        size_square_feet: null,
        has_windows: null,
        window_design_type: null,
        window_material_type: null,
        window_treatment_type: null,
        is_finished: null,
        furnished: null,
        paint_condition: null,
        flooring_wear: null,
        clutter_level: null,
        visible_damage: null,
        countertop_material: null,
        cabinet_style: null,
        fixture_finish_quality: null,
        design_style: null,
        natural_light_quality: null,
        decor_elements: null,
        pool_type: null,
        pool_equipment: null,
        spa_type: null,
        safety_features: null,
        view_type: null,
        lighting_features: null,
        condition_issues: null,
        is_exterior: null,
        pool_condition: null,
        pool_surface_type: null,
        pool_water_quality: null,
      }
      indexes[space] = (indexes[space] || 0) + 1
      Object.assign(layout, {
        space_type: space,
        space_type_index: String(indexes[space]),
        size_square_feet: size,
        is_exterior: true,
        is_finished: finished,
      })
      await emit('layout', layout, key)
      await link('property_has_layout', 'property', key)
      await link('layout_has_structure', key, 'structure')
    }
  }
  const years = table([38, 92, 189, 287, 379, 484], 515, 568)
  const authorities = table([38, 204, 269, 349, 421, 502], 617, 740)
  const current = one(184, 580, 607)
  const byName = new Map()
  for (const [name, mills, market, assessed, exempt, taxable] of authorities) {
    const data = {
      rate: Number(mills),
      market: amount(market),
      assessed: amount(assessed),
      exempt: amount(exempt),
      taxable: amount(taxable),
    }
    if (byName.has(name) || !/^\d+\.\d+$/.test(mills) || data.assessed - data.exempt !== data.taxable)
      throw Error('Inconsistent authority row')
    byName.set(name, data)
  }
  const county = byName.get('Leon County'),
    school = byName.get('School - State Law'),
    city = byName.get('City of Tallahassee')
  if (
    !county ||
    !school ||
    school.taxable !== byName.get('School - Local Board')?.taxable ||
    current !== years[0][0]
  )
    throw invalidSourceRecord;

  for (const [i, [year, land, building, total, savings, classified]] of years.entries()) {
    if (
      !/^(?:19|20)\d\d$/.test(year) ||
      +year !== +current - i ||
      amount(classified) > amount(total) ||
      (!i && [...byName.values()].some((a) => a.market !== amount(total)))
    )
      throw invalidSourceRecord;
    const key = 'tax_' + year
    await emit(
      'tax',
      {
        tax_year: +year,
        property_land_amount: amount(land),
        property_building_amount: amount(building),
        property_market_value_amount: amount(total),
        homestead_cap_loss_amount: amount(savings),
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
        ...(!i
          ? {
              property_assessed_value_amount: county.assessed,
              property_exemption_amount: county.exempt,
              county_taxable_value_amount: county.taxable,
              property_taxable_value_amount: county.taxable,
              school_taxable_value_amount: school.taxable,
              city_taxable_value_amount: city?.taxable,
              millage_rate: Number([...byName.values()].reduce((a, b) => a + b.rate, 0).toFixed(5)),
            }
          : {}),
      },
      key,
    )
    await link('property_has_tax', 'property', key)
  }
  const transfers = !cells.some((c) => c.y >= 340 && c.y <= 416)
    ? []
    : table([39, 127, 220, 328, 450], 340, 416)
  const seen = new Set(),
    refs = []
  for (const [i, [date, value, record, kind, condition]] of transfers.entries()) {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    if (
      !match ||
      !/^\d+\/\d+$/.test(record) ||
      seen.has(record) ||
      !kind ||
      !/^(Vacant|Improved)(?: - Multi[- ]Parcel)?$/i.test(condition)
    )
      throw invalidSourceRecord;
    seen.add(record)
    const iso = match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0')
    if (
      +match[3] < 1800 ||
      +match[3] > 2100 ||
      !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString().slice(0, 10) !== iso
    )
      throw invalidSourceRecord;
    // The LCPA dictionary defines Sale Date as month, day and year.
    if (['1899-12-30', '1900-01-01'].includes(iso)) throw Error('Sentinel sale date')
    const multi =
      /\b(?:MULTI(?:PLE)?[ -]?(?:PARCEL|LOT|PROPERTY|FOLIO)S?|BULK|PACKAGE|PORTFOLIO|COMBINED SALE|PARCELS|FOLIOS|LOTS \d+ (?:AND|&|THRU|TO) \d+)\b/i.test(
        [kind, condition, legal].join(' '),
      )
    const price = multi ? undefined : amount(value) || undefined
    refs.push(iso + ' OR ' + record + ' ' + kind + ' ' + condition)
    const name = 'sales_history_' + (i + 1)
    await emit('sales_history', { ownership_transfer_date: iso, purchase_price_amount: price }, name)

    await link('property_has_sales_history', 'property', name)
    const [book, page] = record.split('/')
    const deed = 'deed_' + (i + 1)
    const deed_type = {
      'Quit Claim': 'Quitclaim Deed',
      'Warranty Deed': 'Warranty Deed',
      'Tax Deed': 'Tax Deed',
      'Special Warranty Deed': 'Special Warranty Deed',
    }[kind]
    await emit('deed', { book, page, deed_type }, deed)
    await link('sales_history_has_deed', name, deed)
  }
  await file(refs.join(', '))
  for (let i = 1; i <= transfers.length; i++) await link('deed_has_file', 'deed_' + i, 'file')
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
