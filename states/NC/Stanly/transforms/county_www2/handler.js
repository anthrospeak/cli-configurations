const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const missing =
  /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR|UNADDRESSED|UNAVAILABLE|TBA)\b/
function unitId(value) {
  const unit = clean(value).replace(/^(?:UNIT |APT |SUITE |STE |#)\s*/, '')
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || missing.test(unit))
    throw invalidSourceRecord;
  return unit
}
function address(raw) {
  const line = clean(raw)
  if (typeof raw !== 'string' || missing.test(line) || /[\r\n]/.test(raw))
    throw Error('Missing or ambiguous property address')
  const unit = / (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    dir = /^(N|S|W|E|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    last === 'TR'
      ? 'Trl'
      : 'St Rd Ave Dr Ln Cir Ct Blvd Trl Hwy Way Pl Ter Path Loop Pkwy Ext Run Aly Cv Pt Bnd Sq'
          .split(' ')
          .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    (/\b(?:UNIT|APT|SUITE|STE|BOX|LOT|BLDG|\d+)\b/.test(name) && !/^NC \d+$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Stanly',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit ? unitId(unit[1]) : null,
    route_number: null,
  }
}
function iso(value) {
  if (
    !Number.isSafeInteger(value) ||
    value === 0 ||
    value === 18991230 ||
    value === 19000101 ||
    value <= Date.UTC(1900, 0, 1, 23) ||
    value >= Date.UTC(2100, 0, 1)
  )
    return null
  return new Date(value).toISOString().slice(0, 10)
}
const endpoint = 'https://www2.stanlycountync.gov/gisphotoviewer/propertyCard.ashx'
const valid = /^[1-9]\d{0,8}$/
async function load(id, read) {
  // This publisher emits one fixed-width, uncompressed PDF text stream per card.
  // Reject other formats and multi-card properties rather than guessing row positions.
  const data = await read('record', { pin: [id] })
  const pages = Array.from(data.matchAll(/^stream\r?\n([\s\S]*?)\r?\nendstream/gm), (s) =>
    Array.from(s[1].matchAll(/^\((.*)\) '\r?$/gm), (m) => m[1].replace(/\\([()\\])/g, '$1')),
  )
  if (
    !data.startsWith('%PDF-') ||
    !data.includes('%%EOF') ||
    data.match(/\/Type\s*\/Page\b/g)?.length !== pages.length ||
    ![1, 2].includes(pages.length)
  )
    throw Error('Expected a single card with optional land use schedule')
  const rows = pages.at(-1),
    schedule = pages.length === 2 ? pages[0] : null
  if (
    schedule &&
    (schedule.length !== 17 ||
      !schedule[8].includes('USE-CLASS') ||
      [1, 2, 3, 4, 5, 6].some((i) => schedule[i] !== rows[i]))
  )
    throw invalidSourceRecord;
  const valuation = rows.length - 7
  if (
    ![65, 66].includes(valuation) ||
    !rows[1].includes('|PROPERTY DESCRIPTION') ||
    !rows[1].includes('|MAP NUMBER') ||
    !rows[1].endsWith('CARD NO') ||
    !rows[valuation].includes('VALUATION|') ||
    !rows[valuation].includes('SALE|')
  )
    throw invalidSourceRecord;
  const col = (i, k) => clean(rows[i].split('|')[k])
  const header = /^\+OWNERSHIP\s+\d+\s+(\d{4})\s+\d{1,2}\/\d{1,2}\/\d{4}/.exec(rows[1])
  const map = /^([1-9]\d{11}) 1$/.exec(col(2, 3))
  const number = /^RECORD NUMBER: (\d+)$/.exec(col(3, 3))?.[1]
  if (!map || number !== id || !header || +header[1] < 1901 || +header[1] >= 2100)
    throw invalidSourceRecord;
  const street = col(6, 1),
    site = address(street)
  const vacant = /^ VACANT\s+AYB\s+EYB\s*\|/.test(rows[40])
  const expected = vacant ? 'VAC ' + street.replace(/^\S+ /, '') : 'HSE ' + street
  if (col(2, 1) !== expected || !col(6, 0).startsWith('DEED:'))
    throw invalidSourceRecord;
  const dwelling = /^ DWELLING\s+.*?AYB (\d{4}) EYB\s*(\d{4})?\s*\|/.exec(rows[40])
  const cost =
    /HSF:\s+(\d+)\.00\s+%COMP:\s+100\s+RPCN:\s+\d+\s+[\d.]+\s+(\d+)\s+-.*=\s+(\d+)\s*$/.exec(
      rows.find((v) => v.includes('HSF:')) || '',
    )
  if (
    !vacant &&
    (!dwelling ||
      !cost ||
      +dwelling[1] < 1600 ||
      +dwelling[1] > +header[1] ||
      +dwelling[2] > +header[1])
  )
    throw Error('Unsupported dwelling or cost line')
  const legal = [2, 3, 4, 5]
    .map((i) => col(i, 1))
    .filter(Boolean)
    .join(' ')
  const property = vacant
    ? {
        parcel_identifier: number,
        property_legal_description_text: legal,
        property_type: 'LandParcel',
      }
    : {
        parcel_identifier: number,
        property_legal_description_text: legal,
        property_type: 'Building',
        build_status: 'Improved',
        property_usage_type: 'Residential',
        property_structure_built_year: +dwelling[1],
        area_under_air: cost[1],
      }
  if (dwelling?.[2]) property.property_effective_built_year = +dwelling[2]
  const zone = /^([A-Z0-9-]+) \d{4}$/.exec(col(10, 4))
  if (zone) property.zoning = zone[1]
  const location = {
    township: col(2, 2) || null,
    lot: /^L(?:OT|TS?)\s*([\d/]+)\b/.exec(col(3, 1))?.[1] || null,
    block: /\bBLK (\w+)/.exec(col(3, 1))?.[1] || null,
    range: null,
    section: null,
  }
  const amounts = ['LAND', 'OTHERFEAT', 'STRUCTURE', 'TOTAL'].map((name, i) => {
    const value = col(valuation + 2 + i, 3)
    if (
      i === 1 &&
      col(valuation + 3, 0) === 'OTHERFEAT' &&
      !value &&
      rows[33].trim().endsWith('OTHER VALUE:')
    )
      return 0
    if (i === 2 && vacant && col(valuation + 4, 0) === 'STRUCTURE' && !value) return 0
    if (col(valuation + 2 + i, 0) !== name || !/^\d+$/.test(value))
      throw Error('Invalid current appraisal value')
    return Number(value)
  })
  const [land, other, building, total] = amounts
  if (
    land + other + building !== total ||
    (vacant ? building !== 0 : +cost[3] !== building) ||
    !total ||
    !rows[21].endsWith(' ' + land) ||
    (other > 0 && !rows[33].endsWith(' ' + other)) ||
    !rows[valuation].endsWith(' ' + total) ||
    !rows[valuation + 6].includes('APPRAISED-VALUE:') ||
    !rows[valuation + 6].endsWith(' ' + total)
  )
    throw invalidSourceRecord;
  const tax = {
    tax_year: +header[1],
    property_land_amount: land,
    property_building_amount: building + other,
    property_market_value_amount: total,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (!vacant) {
    tax.building_depreciated_value_amount = building
    tax.building_replacement_cost_amount = +cost[2]
  }
  if (schedule) {
    const amounts = schedule.slice(13, 17).map((x) => Number(x.split(':')[1]))
    const [value, use, , deferred] = amounts
    if (
      !schedule[14].includes('LAND USE VALUE:') ||
      !schedule[16].includes('DEFERRED VALUE:') ||
      value !== land ||
      use + deferred !== land ||
      use <= 0
    )
      throw Error('Invalid use valuation')
    tax.agricultural_valuation_amount = use
  }
  const result = {
    site,
    property,
    location,
    tax,
    owners: [col(2, 0), col(3, 0)],
    acres: Number(/(\d+\.\d+) ACRES/.exec(clean(rows[8]))?.[1]),
    rows,
  }
  // The sale column has its own book/page, independent of the current ownership deed.
  const stamp = col(valuation + 3, 6),
    ref = /^(\d+)\s*-\s*(\d+)$/.exec(col(valuation + 4, 6))
  if (stamp && stamp !== '00000000') {
    const date = stamp.replace(/^(\d\d)(\d\d)(\d{4})$/, '$3-$1-$2')
    if (
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      iso(Date.parse(date)) !== date ||
      +date.slice(0, 4) > tax.tax_year
    )
      throw invalidSourceRecord;
    result.sale = { ownership_transfer_date: date }
    if (ref && Number(ref[1]) && Number(ref[2])) result.deed = { book: ref[1], page: ref[2] }
    // A single card cannot establish whether the consideration covers multiple parcels.
  }

  return result
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const q = caps.find((c) => c.name === 'record')?.request.multiValueQueryString
  const id = q?.pin?.[0]
  if (
    !id ||
    !valid.test(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const used = new Set()
  const record = await load(id, async (name, expected) => {
    const req = caps.find((c) => c.name === name)?.request
    const actual = req?.multiValueQueryString
    if (
      used.has(name) ||
      req?.method !== 'GET' ||
      req.url !== endpoint ||
      Object.keys(actual || {}).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(actual[k]))
    )
      throw Error('Unexpected capture ' + name)
    used.add(name)
    await writeJson('source_http_request_' + name, req)
    return readCaptureBytes(name).toString()
  })
  if (used.size !== caps.length) throw Error('Extra captures')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++seq, from, to })
  const cite = (type, key, source) =>
    link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  async function put(type, data, key = type) {
    await writeJson(key, data)
    await cite(type, key, 'record')
    return key
  }
  const { site, property, location } = record
  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  if (location) {
    await put('location', location)
    await link('property_has_location', 'property', 'location')
  }
  await put('parcel', { parcel_identifier: property.parcel_identifier })
  await link('property_has_parcel', 'property', 'parcel')
  if (record.rings?.length === 1) {
    await put('geometry', {
      polygon: record.rings[0].map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const { acres, sqft } = record
  if (acres > 0 || sqft > 0) {
    await put('lot', {
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
      lot_size_acre: acres > 0 ? acres : null,
      lot_area_sqft: sqft > 0 ? Math.round(sqft) : null,
      lot_type:
        acres > 0
          ? acres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre'
          : null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  if (record.sale) {
    await put('sales_history', record.sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    if (record.proof) await cite('sales_history', 'sales_history', record.proof)
    if (record.deed) {
      await put('deed', record.deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  // Stanly prints owner lines in surname-first order. Leave trusts and ambiguous composites in the capture.
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let index = 0
  for (const name of new Set(record.owners.map(clean))) {
    if (
      !name ||
      missing.test(name) ||
      /\b(?:TRUST|TRUSTEE|HEIRS|ESTATE|ET AL|C\/O|WIFE|HUSBAND|JR|SR|II|III|IV)\b/.test(name)
    )
      continue
    if (/^[A-Z0-9 .'-]+ (?:LLC|INC|CORP|LTD|LLP|LP|CO|COMPANY|ASSOCIATION)\.?$/.test(name)) {
      const key = await put('company', { name, sunbiz_document_number: null }, 'company_' + ++index)
      await link('company_has_property', key, 'property')
      continue
    }
    const m = /^([A-Z'-]{2,}),? ([A-Z'-]{2,})(?: ([A-Z'-]+))?$/.exec(name)
    if (
      !m ||
      /\b(?:DEPARTMENT|COMPANY|ENTERPRISES|HOLDINGS|PROPERTIES|BANK|CHURCH|FARMS|GROUP|COUNTY|STATE|CITY|INVESTMENTS|REALTY|ASSOCIATES|PARTNERSHIP|TOWN|OF|FAMILY|LLC|INC|CORP)\b/.test(
        name,
      )
    )
      continue
    const key = await put(
      'person',
      {
        first_name: title(m[2]),
        last_name: title(m[1]),
        middle_name: m[3] ? title(m[3]) : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      'person_' + ++index,
    )
    await link('person_has_property', key, 'property')
  }
  await put('file', {
    name: 'Stanly County property record card' + ' ' + id,
    original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await put('tax', record.tax)
  await link('property_has_tax', 'property', 'tax')
  const rows = record.rows
  const blank = (keys) => Object.fromEntries(keys.split(' ').map((k) => [k, null]))
  const structure = blank(
    'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
  )
  const [, foundation, exterior, heat, roof] = rows[37].split('|').map(clean)
  structure.foundation_material =
    { BRICK: 'Brick', STONE: 'Stone', CNCRTBLK: 'Concrete Block' }[foundation] || null
  structure.exterior_wall_material_primary = { FACEBRCK: 'Brick', LOG: 'Log' }[exterior] || null
  if (roof === 'COMPSHGL') structure.roof_material_type = 'Composition'
  if (Object.values(structure).some(Boolean)) {
    await put('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  const utility = blank(
    'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
  )
  if (heat === 'CNTRLHTA') {
    utility.heating_system_type = 'Central'
    utility.cooling_system_type = 'CentralAir'
  }
  if (rows.slice(10, 13).some((row) => row.includes('|SPTCTANK|'))) utility.sewer_type = 'Septic'
  if (Object.values(utility).some(Boolean)) {
    await put('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }
  let layoutIndex = 0
  async function space(type, sqft = null, exterior = false) {
    const item = blank(
      'space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality',
    )
    item.space_type = type
    item.space_type_index = String(++layoutIndex)
    item.size_square_feet = sqft
    item.is_finished = !exterior
    item.is_exterior = exterior
    const key = await put('layout', item, 'layout_' + layoutIndex)
    await link('property_has_layout', 'property', key)
  }
  const bedrooms = Number(/\b(\d+) BDRM\|/.exec(rows[39])?.[1])
  if (bedrooms > 0 && bedrooms < 30) for (let i = 0; i < bedrooms; i++) await space('Bedroom')
  for (const line of rows.slice(44, 66)) {
    const bath = /\|\s*(\d+)\.(00|50) FULL BAT\|/.exec(line)
    if (bath && +bath[1] < 30) {
      for (let i = 0; i < +bath[1]; i++) await space('Full Bathroom')
      if (bath[2] === '50') await space('Half Bathroom / Powder Room')
    }
    const area = /^  [A-Z]\|\d+\s+(DECK|OPEN POR|SC PORCH|STOOP|CARPORT)\s*\|\s*(\d+)\|/.exec(line)
    if (area)
      await space(
        {
          DECK: 'Deck',
          'OPEN POR': 'Open Porch',
          'SC PORCH': 'Screened Porch',
          STOOP: 'Stoop',
          CARPORT: 'Carport',
        }[area[1]],
        +area[2],
        true,
      )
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
