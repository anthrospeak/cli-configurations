import * as cheerio from 'cheerio'

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('report'))
  const text = node => node.text().replace(/\s+/g, ' ').trim()
  const request = input.captures.captures.find(c => c.name === 'report').request
  // Screen, print and mobile headings can repeat the same parcel.
  const ids = $('h1').toArray().map(h => /Parcel Details:\s*([\d-]+)/i.exec($(h).text())?.[1].replace(/-/g, ''))
  if (new Set(ids).size !== 1 || !/^\d{18}$/.test(ids[0]) || /^0+$/.test(ids[0]))
    throw Error('Missing or conflicting parcel headings')
  const id = ids[0]
  const query = request.multiValueQueryString.ParcelID
  if (query.length !== 1 || id !== query[0]) throw Error('Parcel mismatch')
  const field = heading => {
    const headings = $('#genData h4').toArray().filter(h => text($(h)).startsWith(heading))
    if (headings.length !== 1) throw Error('Missing or ambiguous ' + heading)
    return $(headings[0]).next('table').find('td').toArray().map(td => text($(td))).filter(Boolean)
  }
  const street = field('Physical Street Address')
  const city = field('Postal City and Zip')
  if (!street.length || street.length > 2 || city.length !== 1) throw Error('Ambiguous physical address')
  const physical = address(street.join(' '), city[0])
  const legal = $('#legalLines').clone()
  legal.children('h3, div').remove()
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(legal) || null,
  }
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.report)
  const description = property.property_legal_description_text
  property.subdivision = /^(.+?)\s+PB\s+\d+\b/i.exec(description)?.[1]
  const use = /Use Code.*?\(Code:\s*(\d{2})\d{2}\)/.exec(text($('#genData')))?.[1]
  if (+use >= 1 && +use <= 9) property.property_usage_type = 'Residential'
  const buildings = text($('#bldngs'))
  const years = [...buildings.matchAll(/Actual Year Built:\s*(\d{4})/gi)]
  if (years.length === 1 && +years[0][1] >= 1800) property.property_structure_built_year = +years[0][1]
  if (years.some(m => +m[1] >= 1800)) property.build_status = 'Improved'
  const units = /\bUNITS\s*(\d+)\s+UNIT/i.exec(buildings)
  const living = /Living Area:\s*([\d,]+)\s*sqft/i.exec(buildings)
  if (years.length === 1 && living) property.livable_floor_area = living[1].replace(/,/g, '')
  if (years.length === 1 && +units?.[1] > 0) property.number_of_units = +units[1]
  await writeJson('property', property)
  await link('property_has_source_http_request', 'property', 'source_http_request')
  await writeJson('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request')
  await writeJson('address', physical)
  // The appraiser's first six digits are range, township and section, in that order.
  await writeJson('location', {
    range: id.slice(0, 2), township: id.slice(2, 4), section: id.slice(4, 6),
    lot: /\bLOTS?\s+([A-Z0-9-]+(?:\s*&\s*[A-Z0-9-]+)?)/i.exec(description)?.[1] || null,
    block: /\bBLK\s+([A-Z0-9]+)\b/i.exec(text(legal))?.[1] || null,
  })
  await link('property_has_address', 'property', 'address')
  await link('property_has_location', 'property', 'location')
  const rows = selector => $(selector + ' tr').toArray().map(row =>
    $(row).children('td').toArray().map(cell => text($(cell))))
  const acreage = Number(rows('#genData').find(r => r[0] === 'Acreage')?.[1])
  if (acreage > 0) {
    const lot = {
      lot_type: acreage > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    lot.lot_size_acre = acreage
    await writeJson('lot', lot)
    await link('property_has_lot', 'property', 'lot')
    await link('lot_has_source_http_request', 'lot', 'source_http_request')
  }
  const elements = rows('#bldngs').filter(r => r.length === 3 && r[0].length < 60)
  const structure = buildingStructure(years.length)
  if (years.length === 1) {
    const info = label => elements.find(r => r[0] === label)?.[2]
    const stories = /^([0-9.]+) STORY/.exec(info('STORY HEIGHT INFO ONLY'))
    if (+stories?.[1] > 0) structure.number_of_stories = +stories[1]
    if (info('SUBSTRUCT') === 'SLAB') structure.foundation_type = 'Slab on Grade'
    if (info('FRAME / CONST TYPE') === 'MASONRY/BLOCK') structure.primary_framing_material = 'Masonry'
    const roof = ['Gable', 'Hip', 'Flat', 'Gambrel', 'Mansard', 'Shed'].find(r => r.toUpperCase() === info('ROOF STRUCTURE')?.split('-')[0])
    if (roof) structure.roof_design_type = roof
    if (/-METAL$/.test(info('ROOF STRUCTURE'))) structure.roof_material_type = 'Metal'
    if (elements.some(r => r[0] === 'CNTRL HEATING / AC' && r[1] === 'Y')) {
      const utility = {
        cooling_system_type: 'CentralAir',
        heating_system_type: 'Central',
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
      await writeJson('utility', utility)
      await link('property_has_utility', 'property', 'utility')
      await link('utility_has_source_http_request', 'utility', 'source_http_request')
    }
  }
  if (years.length) {
    await writeJson('structure', structure)
    await link('property_has_structure', 'property', 'structure')
    await link('structure_has_source_http_request', 'structure', 'source_http_request')
  }
  let index = 0
  async function addLayout(layout) {
    const name = 'layout_' + ++index
    await writeJson(name, layout)
    await link('property_has_layout', 'property', name)
    await link('layout_has_source_http_request', name, 'source_http_request')
  }
  // Layout requires non-null finish and exterior flags. Only named
  // subareas explicitly stating both can be represented.
  if (years.length === 1) {
    for (const [element, units, total] of elements) {
      const space = { 'FCP FINISHED CARPORT': 'Carport', 'UOP UNFIN. OPEN PORCH': 'Open Porch' }[element]
      const size = Number(total.replace(/,/g, ''))
      if (space && size > 0) await addLayout({
        ...buildingLayout(), space_type: space, is_exterior: true,
        is_finished: element.startsWith('FCP'), size_square_feet: size,
      })
    }
  }
  // County can retain the report's book/page even when only MM/YYYY is
  // printed. Never manufacture a day or infer the sale motivation.
  let saleCount = 0
  for (const cells of rows('#saleHist')) {
    const date = /^(\d{2})\/(?:(\d{2})\/)?(\d{4})$/.exec(cells[1])
    if (cells.length !== 6 || !date || +date[1] < 1 || +date[1] > 12 || +date[3] < 1800 || !/^\$[\d,]+(?:\.\d+)?$/.test(cells[5])) continue
    const day = date[2] ? [date[3], date[1], date[2]].join('-') : null
    if (day && (!Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day)) continue
    const sale = 'sales_history_' + ++saleCount
    await writeJson(sale, {
      ownership_transfer_date: day,
      purchase_price_amount: Number(cells[5].replace(/[$,]/g, '')),
    })
    await link('property_has_sales_history', 'property', sale)
    await link('sales_history_has_source_http_request', sale, 'source_http_request')
    const ref = /^(\d+)\s*\/\s*(\d+)$/.exec(cells[0])
    if (ref) {
      const deed = 'deed_' + saleCount
      await writeJson(deed, { book: ref[1], page: ref[2] })
      await link('sales_history_has_deed', sale, deed)
      await link('deed_has_source_http_request', deed, 'source_http_request')
    }
  }
  const year = /Value Summary\s*\((\d{4})\)/i.exec(text($('#valueSummary h3')))?.[1]
  if (!year) return
  const values = rows('#valueSummary')
  const taxes = rows('#parcelTaxes')
  function amount(table, label, index) {
    const raw = table.find(row => row[0]?.toUpperCase() === label)?.[index]
    if (/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(raw)) return Number(raw.replace(/[$,]/g, ''))
    return undefined
  }
  const district = rows('#valueDistrict')
  const column = district[0]?.findIndex(v => /^Taxable Value$/i.test(v))
  const districtValue = pattern => {
    if (!(column > 0)) return undefined
    const amounts = district.filter(r => pattern.test(r[0])).map(r => amount([r], r[0].toUpperCase(), column))
    if (new Set(amounts).size === 1) return amounts[0]
  }
  const tax = {
    school_taxable_value_amount: districtValue(/SCHOOL BOARD/i),
    city_taxable_value_amount: districtValue(/^CITY OF /i),
    agricultural_valuation_amount: amount(values, 'AG CLASSIFIED LAND VALUE', 1),
    tax_year: +year,
    property_assessed_value_amount: amount(values, 'ASSESSED VALUE', 1),
    property_market_value_amount: amount(values, 'JUST MARKET VALUE', 1),
    property_land_amount: amount(values, 'LAND VALUE', 1),
    property_building_amount: amount(values, 'BUILDING VALUE', 1) ?? null,
    property_exemption_amount: amount(values, 'EXEMPTION VALUE (COUNTY)', 1),
    county_taxable_value_amount: amount(values, 'TAXABLE VALUE (COUNTY)', 1),
    monthly_tax_amount: null, period_start_date: null, period_end_date: null,
  }
  if (tax.property_assessed_value_amount == null) return
  const final = taxes[0]?.findIndex(label => label === year + ' Final')
  if (final > 0) {
    tax.yearly_tax_amount = amount(taxes, 'TOTAL TAXES', final)
    tax.millage_rate = amount(taxes, 'MILLAGE RATE', final)
  }
  const prior = rows('#priorValues')
  const assessments = [tax]
  for (const [i, label] of (prior[0] || []).entries()) {
    if (!/^\d{4}$/.test(label) || +label >= +year) continue
    const assessed = amount(prior, 'ASSESSED VALUE', i)
    if (assessed == null) continue
    const history = {
      tax_year: +label,
      property_assessed_value_amount: assessed,
      property_market_value_amount: amount(prior, 'JUST MARKET VALUE', i),
      property_land_amount: amount(prior, 'LAND VALUE', i),
      property_building_amount: amount(prior, 'BUILDING VALUE', i) ?? null,
      property_exemption_amount: amount(prior, 'EXEMPTION VALUE (COUNTY)', i),
      county_taxable_value_amount: amount(prior, 'TAXABLE VALUE (COUNTY)', i),
      monthly_tax_amount: null, period_start_date: null, period_end_date: null,
    }
    const col = taxes[0]?.findIndex(v => v === label + ' Final' || v === 'Last Year (' + label + ')')
    if (col > 0) {
      history.yearly_tax_amount = amount(taxes, 'TOTAL TAXES', col)
      history.millage_rate = amount(taxes, 'MILLAGE RATE', col)
    }
    assessments.push(history)
  }
  for (const assessment of assessments) {
    const name = assessment === tax ? 'tax' : 'tax_' + assessment.tax_year
    await writeJson(name, assessment)
    await link('property_has_tax', 'property', name)
    await link('tax_has_source_http_request', name, 'source_http_request')
  }
  const headings = district[0] || []
  const exempt = headings.indexOf('Exemption')
  if (column <= 0 || exempt <= 0) return
  let count = 0
  for (const row of district.slice(1)) {
    const label = row[0]
    if (!label || row.length !== headings.length || !/^\$/.test(row[column])) continue
    const type = /SCHOOL BOARD/i.test(label) ? 'School Board'
      : /^CITY OF /i.test(label) ? 'Municipal'
        : /BOARD OF COUNTY COMMISSIONERS/i.test(label) ? 'County'
          : /WATER MGMT/i.test(label) ? 'Water District'
            : /MSTU/i.test(label) ? 'Special District' : null
    const jurisdiction = 'tax_jurisdiction_' + ++count
    await writeJson(jurisdiction, { jurisdiction_name: label, jurisdiction_type: type })
    await link('tax_has_tax_jurisdiction', 'tax', jurisdiction)
    await link('tax_jurisdiction_has_source_http_request', jurisdiction, 'source_http_request')
    const exemption = 'tax_exemption_' + count
    await writeJson(exemption, {
      tax_year: +year,
      exemption_value: amount([row], label.toUpperCase(), exempt),
      taxable_value_amount: amount([row], label.toUpperCase(), column),
    })
    await link('tax_jurisdiction_has_tax_exemption', jurisdiction, exemption)
    await link('tax_exemption_has_source_http_request', exemption, 'source_http_request')
  }
}
// Each handler is shipped alone. Preserve street directionals and explicit unit identifiers.
function address(line, cityZip) {
  const city = /^([A-Z][A-Z .'-]*?)[ ,]+(?:FL|FLORIDA)[ ,]+(\d{5})(?:-(\d{4}))?$/.exec(cityZip.trim().toUpperCase())
  let street = line.toUpperCase().trim().replace(/\s+/g, ' ').replace(/\.(?= |$)/g, '')
  const unit = /[ ,]+(?:(?:APT|APARTMENT|UNIT|SUITE|STE|LOT|BLDG|BUILDING)(?:\s+#?\s*|#|(?=\d))|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(street)
  if (unit) street = street.slice(0, unit.index)
  if (!city || !/^3[2-4]\d{3}$/.test(city[2]) || !/^\d+[A-Z]?(?:-\d+)? [A-Z\d '&-]+$/.test(street) ||
      /\b(?:UNKNOWN|NONE|UNASSIGNED|UNAVAILABLE|TBD|VACANT|UNNAMED|ADDRESS|APT|UNIT|SUITE|STE|LOT|BLDG|BUILDING)\b/.test(street) ||
      /^(?:NULL|NONE|UNKNOWN|TBD|UNAVAILABLE)$/.test(city[1])) throw Error('Missing or ambiguous Polk property address')
  const parts = street.split(' ')
  const number = parts.shift()
  const directions = {N:'N',S:'S',E:'E',W:'W',NE:'NE',NW:'NW',SE:'SE',SW:'SW',NORTH:'N',SOUTH:'S',EAST:'E',WEST:'W'}
  const suffixes = {
    STREET:'St', AVENUE:'Ave', BOULEVARD:'Blvd', CIRCLE:'Cir', COURT:'Ct', DRIVE:'Dr', HIGHWAY:'Hwy',
    LANE:'Ln', PARKWAY:'Pkwy', PLACE:'Pl', ROAD:'Rd', TERRACE:'Ter', TRAIL:'Trl', WAY:'Way', LOOP:'Loop',
    CROSSING:'Xing', POINT:'Pt', RIDGE:'Rdg', SQUARE:'Sq', COVE:'Cv', PASS:'Pass', RUN:'Run', PATH:'Path',
    WALK:'Walk', BEND:'Bnd', TRACE:'Trce', EXPRESSWAY:'Expy', PLAZA:'Plz', GARDENS:'Gdns', GROVE:'Grv'
  }
  for (const code of Object.values(suffixes)) suffixes[code.toUpperCase()] = code
  const post = parts.length > 2 && directions[parts.at(-1)] ? directions[parts.pop()] : null
  const suffix = parts.length > 1 && suffixes[parts.at(-1)] ? suffixes[parts.pop()] : null
  const pre = parts.length > 1 && directions[parts[0]] ? directions[parts.shift()] : null
  const name = parts.join(' ')
  if (!parseInt(number,10) || !/[A-Z]/.test(name) || /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
      /\b(?:RD|ST|LN|DR|AVE|CT|BLVD|ROAD|DRIVE|STREET) \d+[A-Z]?$/.test(name) && !/^(?:STATE|COUNTY|US) /.test(name))
    throw Error('Incomplete or ambiguous street or unit')
  return {
    county_name: 'Polk', state_code: 'FL', country_code: 'US',
    city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] || null,
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix, unit_identifier: unit?.[1] || null, route_number: null,
  }
}

function buildingLayout() {
  return {
    space_type: 'Building',
    space_type_index: '1',
    flooring_material_type: null,
    size_square_feet: null,
    has_windows: null,
    window_design_type: null,
    window_material_type: null,
    window_treatment_type: null,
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
    pool_condition: null,
    pool_surface_type: null,
    pool_water_quality: null,
    built_year: null,
    livable_area_sq_ft: null,
  }
}

function buildingStructure(count) {
  return {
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
    number_of_buildings: count,
  }
}
