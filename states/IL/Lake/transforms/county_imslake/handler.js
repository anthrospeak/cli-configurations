import { load } from 'cheerio'
const base = 'https://imslake.org/sd/lake/AssessorDB/'
const prefix = '#ctl00_contentPageContent_'
const valid = (id) =>
  typeof id === 'string' && /^(?:05|11|12|13|14|15)\d{8}$/.test(id)
function value($, key) {
  const field = $(prefix + key)
  if (field.length !== 1) throw Error('Missing or duplicate field ' + key)
  return field.text().trim().replace(/\s+/g, ' ')
}
function verify($, id) {
  if (
    !valid(id) ||
    value($, 'lblPropertyInformation') !== 'Location Information' ||
    value($, 'lblParcelNumberValue') !==
      id.replace(/(..)(..)(...)(...)/, '$1-$2-$3-$4') ||
    value($, 'lblAddress') !== 'Address:' ||
    value($, 'lblCity') !== 'City:' ||
    !$('title').text().includes('Lake County Township Assessors')
  )
    throw invalidSourceRecord;
  for (const key of [
    'lnkCountyTaxBill',
    'lnkCountyExemptions',
    'lnkCountyMap',
  ]) {
    const link = $(prefix + key)
    if (link.length !== 1 || !link.attr('href')?.endsWith('&pin=' + id))
      throw invalidSourceRecord;
  }
}
function number(text) {
  if (!/^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/.test(text))
    throw Error('Invalid township number')
  const n = Number(text.replace(/,/g, ''))
  if (!Number.isSafeInteger(n)) throw Error('Invalid magnitude')
  return n
}
function grid($, key, header) {
  const table = $(prefix + key)
  if (table.length !== 1) throw Error('Missing or duplicate township grid')
  const rows = []
  table.find('tr').each((i, tr) => {
    const cells = []
    $(tr)
      .children('td, th')
      .each((_, cell) => {
        cells.push($(cell).text().trim().replace(/\s+/g, ' '))
      })
    if (i === 0) {
      if (cells.join('|').replace(/\s/g, '') !== header.replace(/\s/g, ''))
        throw Error('Unexpected township columns')
    } else {
      if (cells.length !== header.split('|').length)
        throw Error('Incomplete township row')
      rows.push(cells)
    }
  })
  if (!rows.length) throw invalidSourceRecord;
  return rows
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [c] = input.captures.captures,
    id = /^parcel-(\d{10})$/.exec(c?.name)?.[1]
  if (
    input.captures.captures.length !== 1 ||
    c?.request?.url !== base + 'PropertyDetail.aspx' ||
    c.request.method !== 'GET' ||
    c.request.multiValueQueryString ||
    c.request.body ||
    !input.capture_documents[c.name]
  )
    throw invalidSourceRecord;
  const $ = load(await readCapture(c.name))
  verify($, id)
  const field = (key) => value($, 'lbl' + key + 'Value')
  const site = field('Address').toUpperCase()
  const city = field('City').toUpperCase()
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|E|W|S|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|ST|DR|LN|CT|CIR|WAY|TRL|RD|PL|TER|BLVD|PKWY|RUN|SQ|PATH|GLN|PT|XING|CV|LOOP|HL|HWY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      site,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    /\b(?:UNASSIGNED|NONE|NULL|VACANT|UNKNOWN|UNNAMED|NO ADDRESS|NO NAME|UNAVAILABLE|NOT AVAILABLE|UNK|N A|PENDING|TBD|TBA|NA|REDACTED|WITHHELD|UNDETERMINED|INVALID|MULTIPLE|TEST|X+|BOX|NOT ASSIGNED|UNADDRESSED|UNDEFINED|CONFIDENTIAL|MISSING|PLACEHOLDER)\b/.test(
      site + ' ' + city,
    ) ||
    /\b(?:APT|SUITE|STE|UNIT|LOT|BLDG|RD|DR|PL|AVE|LN|CT|BLVD|N|S|E|W)\b/.test(
      m[3],
    ) ||
    /^0+$/.test(m[6])
  )
    throw invalidSourceRecord;
  const address = {
    country_code: 'US',
    state_code: 'IL',
    county_name: 'Lake',
    city_name: city,
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const emit = async (type, fields, key = type) => {
    await writeJson(key, fields)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[c.name],
  )
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const years = /^(\d{4}) \/ (\d{4})$/.exec(field('YearBuilt'))
  if (
    !years ||
    years
      .slice(1)
      .some((y) => +y < 1700 || +y > new Date().getUTCFullYear() + 1)
  )
    throw invalidSourceRecord;
  property.property_structure_built_year = +years[1]
  property.property_effective_built_year = +years[2]
  const area = number(field('LATotal'))
  if (
    area < 10 ||
    area !==
      number(field('LAFirst')) +
        number(field('LASecond')) +
        number(field('LAOther'))
  )
    throw invalidSourceRecord;
  property.livable_floor_area = String(area)
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: null,
    section: null,
    range: null,
    block: null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Lake County Township Assessors property record ' + id,
    original_url: c.request.url,
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const lot = /^([\d.]+) Acres \/ ([\d,]+) SF$/.exec(field('LotSize'))
  if (!lot || !Number.isFinite(+lot[1])) throw invalidSourceRecord;
  const sqft = number(lot[2])
  if (sqft) {
    const acres = +lot[1]
    if (acres && Math.abs(acres * 43560 - sqft) > 45)
      throw Error('Contradictory lot areas')
    await emit('lot', {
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
      lot_type:
        sqft > 10890
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: sqft,
      lot_size_acre: acres || sqft / 43560,
    })
    await link('property_has_lot', 'property', 'lot')
  }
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
  const basement = field('BasementArea').split(' / ').map(number)
  if (basement.length !== 2 || basement[0] < basement[1])
    throw Error('Conflicting basement areas')
  structure.finished_basement_area = basement[1]
  structure.unfinished_basement_area = basement[0] - basement[1]
  const model = field('Model').toUpperCase()
  if (/^(?:ONE|TWO|THREE) STORY$/.test(model))
    structure.number_of_stories = {
      'ONE STORY': 1,
      'TWO STORY': 2,
      'THREE STORY': 3,
    }[model]
  if (model === 'RANCH') structure.architectural_style_type = 'Ranch'
  const roof = field('RoofCover')
  if (/^Wood shingles?$/i.test(roof)) {
    structure.roof_covering_material = 'Wood Shingle'
    structure.roof_material_type = 'Wood'
  }
  if (/^Comp sh/i.test(roof)) structure.roof_material_type = 'Composition'
  if (/Asphalt Shingle/i.test(roof)) structure.roof_material_type = 'Shingle'
  // Room and amenity counts do not establish the required finish and exterior flags.
  await emit('structure', structure)
  await link('property_has_structure', 'property', 'structure')
  if (value($, 'lblCACValueYN') === 'Yes') {
    await emit('utility', {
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
      cooling_system_type: 'CentralAir',
    })
    await link('property_has_utility', 'property', 'utility')
  }
  const assessments = grid(
    $,
    'GridView1',
    'Year|Level|Farm Land Assessed|Farm Building Assessed|Land Assessed|Building Assessed|Total Assessed|Land Market|Building Market|Total Market',
  )
  const seen = new Set()
  for (const [y, level, ...values] of assessments) {
    if (!/^(?:19|20)\d\d$/.test(y) || seen.has(y))
      throw Error('Missing or duplicate assessment year')
    seen.add(y)
    const [
      farmLand,
      farmBuilding,
      land,
      building,
      total,
      landMV,
      buildingMV,
      market,
    ] = values.map((v) => number(v.replace(/^\$/, '')))
    if (
      farmLand + farmBuilding + land + building !== total ||
      Math.abs(landMV + buildingMV - market) > 1
    )
      throw Error('Conflicting assessment components')
    const key = 'tax_' + y
    await emit(
      'tax',
      {
        tax_year: +y,
        property_land_amount: land + farmLand,
        property_building_amount: building + farmBuilding,
        agricultural_valuation_amount: farmLand + farmBuilding,
        property_assessed_value_amount: total,
        property_market_value_amount: market,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      key,
    )
    await link('property_has_tax', 'property', key)
  }
  const history = $(prefix + 'GridView2')
  if (
    history.length === 1 &&
    history.text().trim() === 'No recent sales on file'
  )
    return
  const sales = grid($, 'GridView2', 'Date of Sale|Sale Price|Sale Validity')
  let previous
  for (const [i, [date, price, validity]] of sales.entries()) {
    const match = /^(\d\d)\/(\d\d)\/((?:18|19|20)\d\d)$/.exec(date)
    if (!match) throw Error('Expected a sale date')
    const iso = match[3] + '-' + match[1] + '-' + match[2]
    if (
      ['1899-12-30', '1900-01-01'].includes(iso) ||
      new Date(iso).toISOString().slice(0, 10) !== iso ||
      (previous && iso >= previous)
    )
      throw invalidSourceRecord;
    previous = iso
    // The grid shows transaction prices without parcel counts or allocations.
    // Retain each transfer date and leave unallocated amounts in the source.
    if (price) number(price.replace(/^\$/, ''))
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', { ownership_transfer_date: iso }, key)
    await link('property_has_sales_history', 'property', key)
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
