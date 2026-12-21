const pages = ['summary', 'appraisal']
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const directions = /^(N|E|S|W|NE|SE|SW|NW)$/
const suffixes =
  'St Ave Blvd Rd Dr Ct Pl Pkwy Ln Ter Cir Way Aly Hwy Trl Sq Run Pike Pt Vw Path Walk Hl Rdg Row Park'.split(
    ' ',
  )
const unknown =
  /\b(?:UNKNOWN|UNK|UNDEFINED|NOT ASSIGNED|NOT APPLICABLE|NONAME|NO STREET|NOT KNOWN|NOT PROVIDED|UNDEVELOPED|NO NUMBER|SITUS|UNIDENTIFIED|NULL|NONE|TBD|TEST|PENDING|UNASSIGNED|UNNAMED|UNAVAILABLE|NO NAME|NO ADDRESS|NO SITUS|ADDRESS|UNDETERMINED|NOT AVAILABLE|VARIOUS|MULTIPLE|VACANT|NA|PO BOX|N A)\b/

function site(line, city = null, zip = null) {
  const value = clean(line).toUpperCase()
  const match =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9'. -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      value,
    )
  if (!match || unknown.test(value) || (match[3] && !/[A-Z1-9]/.test(match[3])))
    throw Error('Invalid property address')
  const words = match[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const end = words.pop()
  const suffix =
    { AV: 'Ave', WY: 'Way', LA: 'Ln', HILL: 'Hl', RIDGE: 'Rdg', VIEW: 'Vw' }[end] ||
    suffixes.find((s) => s.toUpperCase() === end)
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !suffix ||
    !words.length ||
    words.some(
      (w) => !/[A-Z]/.test(w) || directions.test(w) || /^(?:APT|UNIT|STE|SUITE|LOT|BLDG)$/.test(w),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: match[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Hamilton',
    state_code: 'OH',
    country_code: 'US',
  }
}

const origin = 'https://wedge.hcauditor.org'
const titles = {
  summary: 'Property Summary',
  appraisal: 'Appraisal Information',
  transfers: 'Transfer History',
  value_history: 'Value History',
  payment_details: 'Payment Details',
}
const text = (s) =>
  clean(
    s
      .replace(/<[^>]*>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&nbsp;/g, ' '),
  )

function header(html, page) {
  const values = {}
  for (const [, k, v] of html.matchAll(/<dt\b[^>]*>([^<]+)<\/dt>\s*<dd>([^<]*)<\/dd>/g)) {
    if (Object.hasOwn(values, k)) throw Error('Duplicate parcel header')
    values[k] = text(v)
  }
  const pin = values['Parcel ID']
  const year = /^(20\d\d) Payable 20\d\d$/.exec(values['Tax Year'])?.[1]
  if (
    !/[1-9]/.test(pin?.slice(0, 13)) ||
    !/^\d{3}-\d{4}-\d{4}-\d{2}$/.test(pin) ||
    !year ||
    !html.includes('<title>' + titles[page] + ' | ' + pin + ' | ' + year + '</title>')
  )
    throw invalidSourceRecord;
  const full = pin.replaceAll('-', '')
  const path = '/view/re/' + full + '/' + year + '/'
  if (!html.includes('href="' + path + page + '" aria-current="page"'))
    throw Error('Incorrect Auditor page')
  return { id: '0' + full.slice(0, 11), path, year: Number(year), address: site(values.Address) }
}

function writer({ input, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function source(key) {
    const request = input.captures.captures.find((c) => c.name === key)?.request
    if (request?.method !== 'GET') throw Error('Missing source request')
    await writeJson('source_http_request_' + key, request)
    await link(
      'source_http_request_has_source_document',
      'source_http_request_' + key,
      input.capture_documents[key],
    )
    return request
  }
  async function emit(type, name, data, ...sources) {
    await writeJson(name, data)
    for (const key of sources)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + key)
  }
  return { link, source, emit }
}

function table(html, title, required = true) {
  const found = [...html.matchAll(/<caption>\s*([^<]+?)\s*<\/caption>([\s\S]*?)<\/table>/g)].filter(
    (m) => text(m[1]) === title,
  )
  if (found.length !== 1) {
    if (!found.length && !required) return []
    throw Error('Expected one table: ' + title)
  }
  const body = found[0][2].split('<tbody>')[1]?.split('</tbody>')[0]
  if (!body) throw Error('Missing table body')
  return [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((cell) => text(cell[1])),
  )
}

function amount(value) {
  if (value == null || value === '') return undefined
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value))
    throw Error('Invalid numeric field: ' + value)
  return Number(value.replace(/[$,]/g, ''))
}

function date(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (!m) throw Error('Missing or invalid transfer date')
  const day = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (
    new Date(day).toISOString().slice(0, 10) !== day ||
    day < '1800' ||
    ['1899-12-30', '1900-01-01', '1970-01-01'].includes(day)
  )
    throw invalidSourceRecord;
  return day
}

async function mapPreparedRecord(ctx) {
  const { link, source, emit } = writer(ctx)
  const html = {}
  let primary
  if (ctx.input.captures.captures.length !== pages.length) throw invalidSourceRecord;
  for (const page of pages) {
    const key = page.replace('_', '')
    const request = await source(key)
    html[page] = await ctx.readCapture(key)
    const info = header(html[page], page)
    if (
      request.url !== origin + info.path + page ||
      request.multiValueQueryString ||
      (primary && JSON.stringify(primary) !== JSON.stringify(info))
    )
      throw Error('Conflicting parcel evidence')
    primary = info
    await emit(
      'file',
      'file_' + key,
      { name: titles[page] + ' ' + info.id, original_url: request.url },
      key,
    )
  }
  const { id, address, year } = primary
  const pageKeys = pages.map((p) => p.replace('_', ''))
  const details = Object.fromEntries(
    [
      ...html.summary.matchAll(
        /<div class="font-bold">([^<]+)<\/div>\s*<div class="pl-2">([^<]*)<\/div>/g,
      ),
    ].map((m) => [text(m[1]), text(m[2])]),
  )
  const summary = Object.fromEntries(table(html.summary, 'Appraisal/Sales Summary'))
  const built = amount(summary['Year Built'])
  const single = /^510 - SINGLE FAMILY DWLG$/.test(details['Auditor Land Use'])
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: details['Property Description'] || null,
    property_structure_built_year: built >= 1700 && built <= year + 1 ? built : undefined,
    build_status: built >= 1700 && built <= year + 1 ? 'Improved' : undefined,
    property_usage_type: single ? 'Residential' : undefined,
    number_of_units: single ? 1 : undefined,
  }
  await emit('normalized_address', 'normalized_address', address, ...pageKeys)
  async function emitProperty(...sources) {
    await emit('property', 'property', property, ...sources)
    await link('property_has_address', 'property', 'normalized_address')
    await emit('location', 'location', location, 'summary')
    await link('property_has_location', 'property', 'location')
    for (const key of pageKeys) await link('property_has_file', 'property', 'file_' + key)
  }
  const legal = property.property_legal_description_text || ''
  const location = { township: null, range: null, section: null, block: null }
  const lot = /\bLOT (\d+[A-Z]?)\b/.exec(legal)
  if (lot && !/\b(?:PT|PART|LOTS|AND)\b|&/.test(legal) && legal.match(/\bLOT\b/g).length === 1) {
    location.lot = lot[1]
    location.block = /\bBL(?:K)? ([A-Z0-9]+)$/.exec(legal)?.[1] || null
  }

  const blankLot = {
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
  const blankLayout = {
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
  const blankStructure = {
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
  const blankUtility = {
    cooling_system_type: null,
    heating_system_type: null,
    public_utility_type: null,
    sewer_type: null,
    water_source_type: null,
    plumbing_system_type: null,
    plumbing_system_type_other_description: null,
    electrical_panel_capacity: null,
    electrical_wiring_type: null,
    hvac_condensing_unit_present: null,
    electrical_wiring_type_other_description: null,
    solar_panel_type: null,
    solar_panel_type_other_description: null,
    smart_home_features: null,
    smart_home_features_other_description: null,
    hvac_unit_condition: null,
    hvac_unit_issues: null,
  }
  const buildings = table(html.appraisal, 'Structure List', false)
  const residential =
    buildings.length === 1 &&
    html.appraisal.includes('<caption>Residential Appraisal Data</caption>')
  const card = residential
    ? Object.fromEntries(table(html.appraisal, 'Residential Appraisal Data'))
    : {}
  const area = residential
    ? Object.fromEntries(table(html.appraisal, 'Residential Appraisal Data Continued'))
    : {}
  if (residential) {
    if (
      amount(area['Year Built']) !== built ||
      amount(buildings[0].at(-1)) !== built ||
      amount(area['Finished Square Footage']) !== amount(buildings[0].at(-2))
    )
      throw invalidSourceRecord;
    const floors = ['First Floor', 'Upper Floor', 'Half Floor'].map((label) =>
      amount(area[label + ' Area (sq. ft.)']),
    )
    if (
      floors.every((v) => v != null) &&
      floors.reduce((a, b) => a + b, 0) !== amount(area['Finished Square Footage'])
    )
      throw invalidSourceRecord;
    if (amount(area['Finished Square Footage']) >= 10)
      property.livable_floor_area = String(amount(area['Finished Square Footage']))
  }
  await emitProperty('summary', 'appraisal')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'summary')
  await link('property_has_parcel', 'property', 'parcel')
  // Only the first line in the labeled owner block, never the mailing address.
  const owner = text(
    /Owner Name and Address<\/div>\s*<div[^>]*>([^<\r\n]*)/.exec(html.summary)?.[1] || '',
  )
  if (
    /^[A-Z0-9][A-Z0-9 .'\-]+ (?:LLC|INC|CORP|LTD|LP)\.?$/.test(owner) &&
    !/\b(?:AND|ET AL|TR|TRUST|DBA|C O|UNKNOWN|LLC .+|INC .+)\b/.test(owner)
  ) {
    await emit('company', 'company', { name: owner, sunbiz_document_number: null }, 'summary')
    await link('company_has_property', 'company', 'property')
  }
  const acres = amount(summary.Acreage)
  if (acres > 0) {
    await emit(
      'lot',
      'lot',
      {
        ...blankLot,
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_size_acre: acres,
      },
      'summary',
    )
    await link('property_has_lot', 'property', 'lot')
  }
  const values = Object.fromEntries(table(html.summary, 'Tax/Credit/Value Summary'))
  const current = {
    tax_year: year,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
    property_assessed_value_amount: amount(details['Assessed Value']),
    millage_rate: amount(details['Effective Tax Rate']),
    yearly_tax_amount: amount(details['Total Tax']),
    property_market_value_amount: amount(values['Market Total Value']),
    property_land_amount: amount(values['Market Land Value']),
    property_building_amount: amount(values['Market Improvement Value']) ?? null,
    property_exemption_amount: amount(values['Exempt Value']),
    agricultural_valuation_amount: amount(values['CAUV Value']),
  }
  if (
    current.property_market_value_amount == null ||
    current.property_building_amount == null ||
    current.property_land_amount + current.property_building_amount !==
      current.property_market_value_amount
  )
    throw Error('Invalid summary market values')
  await emit('tax', 'tax', current, 'summary')
  await link('property_has_tax', 'property', 'tax')
  if (summary['Last Transfer Date']) {
    const price = amount(summary['Last Sale Amount'])
    await emit(
      'sales_history',
      'sales_history',
      {
        ownership_transfer_date: date(summary['Last Transfer Date']),
        purchase_price_amount:
          price > 0 && amount(summary['# of Parcels Sold']) === 1 ? price : undefined,
      },
      'summary',
    )
    await link('property_has_sales_history', 'property', 'sales_history')
    const kind = summary['Deed Type']
    const deed = /Quit Claim Deed/i.test(kind)
      ? 'Quitclaim Deed'
      : /Special Warranty Deed/i.test(kind)
        ? 'Special Warranty Deed'
        : /Warranty Deed/i.test(kind)
          ? 'Warranty Deed'
          : undefined
    const number = summary['Deed Number']
    if (deed || number) {
      await emit(
        'deed',
        'deed',
        { deed_type: deed, instrument_number: number || undefined },
        'summary',
      )
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file_summary')
    }
  }
  for (const [i, row] of buildings.entries()) {
    const size = amount(row.at(-2)),
      builtYear = amount(row.at(-1))
    if (!size) continue
    const name = 'layout_building_' + (i + 1)
    await emit(
      'layout',
      name,
      {
        ...blankLayout,
        space_type: 'Building',
        space_type_index: String(i + 1),
        is_finished: true,
        is_exterior: false,
        built_year: builtYear > 0 ? builtYear : undefined,
        size_square_feet: size,
        livable_area_sq_ft: residential ? size : undefined,
      },
      'appraisal',
    )
    await link('property_has_layout', 'property', name)
    if (!residential) continue
    const structure = {
      ...blankStructure,
      number_of_stories: amount(area.Stories),
      foundation_type:
        { 'Full Basement': 'Full Basement', 'Part Basement': 'Partial Basement' }[
          card['Basement Type']
        ] ?? null,
      exterior_wall_material_primary: card['Exterior Wall Type'] === 'Brick' ? 'Brick' : null,
      finished_basement_area: amount(area['Finished Basement (sq. ft.)']),
      finished_base_area: amount(area['First Floor Area (sq. ft.)']),
      finished_upper_story_area: amount(area['Upper Floor Area (sq. ft.)']),
    }
    await emit('structure', 'structure', structure, 'appraisal')
    await link('property_has_structure', 'property', 'structure')
    await link('layout_has_structure', name, 'structure')
    if (card['Air Conditioning'] === 'Central') {
      await emit(
        'utility',
        'utility',
        { ...blankUtility, cooling_system_type: 'CentralAir' },
        'appraisal',
      )
      await link('property_has_utility', 'property', 'utility')
      await link('layout_has_utility', name, 'utility')
    }
    let n = 0
    for (const [label, space] of [
      ['Bedrooms', 'Bedroom'],
      ['Full Bathrooms', 'Full Bathroom'],
      ['Half Bathrooms', 'Half Bathroom / Powder Room'],
    ]) {
      const count = amount(card['# of ' + label])
      if (count !== amount(summary['# ' + label]) || !Number.isInteger(count) || count > 100)
        throw invalidSourceRecord;
      for (let j = 0; j < count; j++) {
        const room = 'layout_room_' + ++n
        await emit(
          'layout',
          room,
          {
            ...blankLayout,
            space_type: space,
            space_type_index: '1.' + n,
            is_finished: true,
            is_exterior: false,
          },
          'summary',
          'appraisal',
        )
        await link('property_has_layout', 'property', room)
        await link('layout_has_layout', name, room)
      }
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
