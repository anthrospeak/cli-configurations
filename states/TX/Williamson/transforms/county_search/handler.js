function blankLot() {
  return {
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
}

function blankLayout() {
  return {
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
}

function blankStructure() {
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
  }
}

function blankUtility() {
  return {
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
}

import * as cheerio from 'cheerio'

const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
const cell = ($, key) => clean($('[id$="_View_' + key + '"]').text())
const fields = ($, row) =>
  $(row)
    .children('td')
    .toArray()
    .map((e) => clean($(e).text()))
const rows = ($, id) =>
  $('[id$="_View_' + id + '"] tr')
    .toArray()
    .map((r) => fields($, r))
    .filter((r) => r.length)

function street(line, city, zip, plus = null) {
  if (!/^[A-Z][A-Z '-]*$/.test(upper(city)) || !/^(?!00000|99999)\d{5}$/.test(zip) ||
      /\b(?:UNKNOWN|NONE|UNASSIGNED|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNAVAILABLE|TBD|NULL|VACANT|UNNAMED|REDACTED|NOT AVAILABLE|UNDETERMINED|UNDEVELOPED|PLACEHOLDER|P\.?O\.? BOX|N\/A)\b/i.test(line + ' ' + city))
    throw invalidSourceRecord;
  const tokens = upper(line).replace(/ #\s*(\w+)$/, ' UNIT $1').split(' ')
  const unit = /^(?:APT|UNIT|STE|#)$/.test(tokens[tokens.length - 2]) ? tokens.splice(-2)[1] : null
  const number = tokens.shift()
  const direction = /^(N|S|E|W|NW|NE|SE|SW)$/
  const pre = direction.test(tokens[0]) ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffix =
    'Dr Ln Ct St Ave Blvd Cv Cir Pl Pkwy Ter Way Rd Loop Path Trl Pass Bnd Pt Run Xing Hwy Sq Grv Park Rdg Spur'
      .split(' ')
      .find((t) => t.toUpperCase() === tokens[tokens.length - 1])
  if (suffix) tokens.pop()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (unit && !/^[A-Z0-9-]+$/.test(unit)) || !tokens.length || !/[A-Z]/.test(tokens.join('')) ||
    tokens.some((t) => direction.test(t) || /^(?:APT|UNIT|STE|SUITE|BLDG|LOT|AND)$|[#;,/&]/.test(t))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'TX',
    county_name: 'Williamson',
    city_name: upper(city),
    postal_code: zip,
    plus_four_postal_code: plus,
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    unit_identifier: unit,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: from + '_has_' + to })
  const requests = {}
  for (const { name, request } of input.captures.captures) {
    const source = 'source_http_request_' + name.replace(/-/g, '_')
    requests[name] = request
    await writeJson(source, request)
    if (input.capture_documents)
      await link('source_http_request_has_source_document', source, input.capture_documents[name])
  }
  async function emit(type, name, data, source = 'card') {
    await writeJson(name, data)
    await link(
      type + '_has_source_http_request',
      name,
      'source_http_request_' + source.replace(/-/g, '_'),
    )
    return name
  }
  if (input.captures.captures.length !== 1 || requests.card?.method !== 'GET')
    throw invalidSourceRecord;
  const html = await readCapture('card')
  const $ = cheerio.load(html)
  const id = cell($, 'tdPropertyID')
  const text = upper(cell($, 'tdPropertyAddress'))
  if (!/^R\d+$/.test(id) || requests.card.url !== 'https://search.wcad.org/Property-Detail/PropertyQuickRefID/' + id ||
      $('[id$="_View_tdPropertyID"]').length !== 1 || $('[id$="_View_tdPropertyAddress"]').length !== 1 ||
      cell($, 'tdGIPropertyStatus') !== 'Active' ||
      !cell($, 'tdGIAccount') || !text)
    throw invalidSourceRecord;
  // The item description repeats the same record's parcel and situs.
  const descriptions = [...html.matchAll(/ItemDescription"\]\s*=\s*"([^"]+)"\s*\+\s*" - "\s*\+\s*"([^"]+)"/g)]
  if (!descriptions.length || descriptions.some(m => m[1] !== id || upper(m[2]) !== text))
    throw invalidSourceRecord;
  const site = text.match(/^([^,]+), ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/)
  if (!site) throw invalidSourceRecord;
  const address = street(site[1], site[2], site[3], site[4])
  await emit('normalized_address', 'normalized_address', address)
  const legal = cell($, 'tdGILegalDescription')
  if (/\b(?:LOTS|BLOCKS)\b/i.test(legal)) throw Error('Multiple legal lots or blocks')
  const lot = upper(legal).match(/\bLOT\s+([\w-]+)/)?.[1] ?? null
  const block = upper(legal).match(/\bBLOCK\s+([\w-]+)/)?.[1] ?? null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (cell($, 'tdGIPropertyType') === 'Residential') property.property_usage_type = 'Residential'
  if (/^S\d+ - /i.test(legal)) property.subdivision = legal.split(',')[0].replace(/^S\d+ - /i, '')
  const main = $('.segmentTableColumn2.table-responsive-cell')
    .toArray()
    .filter((e) => clean($(e).text()) === 'Main Area')
  if (main.length === 1) {
    const year = fields($, $(main[0]).parent())[2]
    if (/^\d{4}$/.test(year)) property.property_structure_built_year = Number(year)
    property.build_status = 'Improved'
  }
  await emit('property', 'property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const location = { lot, block, range: null, section: null, township: null }
  await emit('location', 'location', location)
  await link('property_has_location', 'property', 'location')
  await emit('parcel', 'parcel', { parcel_identifier: id })
  function person(first, middle, last) {
    const title = (s) => s.toLowerCase().replace(/(^|[ '-])[a-z]/g, (c) => c.toUpperCase())
    return {
      first_name: title(first),
      middle_name: middle ? title(middle) : null,
      last_name: title(last),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  }
  const parties = new Map()
  async function owners(raw, sale) {
    const text = upper(raw)
    const entries = []
    if (/\b(?:LLC|LP|LTD|INC|CORP|COMPANY|SERVICING|BANK)\b|^SECRETARY OF HOUSING\b/.test(text)) {
      entries.push(['company', { name: clean(raw), sunbiz_document_number: null }])
    } else {
      const family = text.match(/^([A-Z'-]+), (.+)$/)
      if (!family) return
      for (const part of family[2].split(/\s+&\s+/)) {
        const m = part.match(/^([A-Z'-]+)(?: ([A-Z]+)\.?)?$/)
        if (m) entries.push(['person', person(m[1], m[2], family[1])])
      }
    }
    for (const [type, entry] of entries) {
      const key = JSON.stringify(entry)
      if (!parties.has(key)) parties.set(key, await emit(type, type + '_' + parties.size, entry))
      const name = parties.get(key)
      if (sale) await link('sales_history_has_' + type, sale, name)
      else {
        await link(type + '_has_property', name, 'property')
        if (mailing) await link(type + '_has_mailing_address', name, 'normalized_address_mail')
      }
    }
  }
  const mailing = $('[id$="_View_tdOIMailingAddress"]')
    .text()
    .trim()
    .match(/^([^\n]+)\s*\n\s*([A-Z '-]+),\s+([A-Z]{2})\s+(\d{5})(?:-(\d{4}))?$/)
  if (mailing) {
    const mail = street(mailing[1], mailing[2], mailing[4], mailing[5])
    mail.state_code = mailing[3]
    delete mail.county_name
    await emit('normalized_address', 'normalized_address_mail', mail)
  }
  await owners(cell($, 'tdOIOwnerName'), null)
  const recordFile = await emit('file', 'file', {
    name: 'WCAD appraisal record',
    original_url: requests.card.url,
  })
  await link('property_has_file', 'property', recordFile)
  const sales = rows($, 'tblSalesHistoryData')
  const chronological = (date) => {
    const [month, day, year] = date.split('/')
    return Number(year) * 10000 + Number(month) * 100 + Number(day)
  }
  const instruments = new Set()
  for (const row of sales) {
    const number = row[3]
    if (!number || number === '-') continue
    if (instruments.has(number)) throw Error('Duplicate or conflicting deed number')
    instruments.add(number)
  }
  sales.sort((a, b) => chronological(b[0]) - chronological(a[0]))
  for (const [i, [date, seller, buyer, instrument, volumePage]] of sales.entries()) {
    const m = date.match(/^(\d\d?)\/(\d\d?)\/(\d{4})$/)
    if (!m || sales[i].length !== 5) throw invalidSourceRecord;
    const ownership_transfer_date = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
    if (new Date(ownership_transfer_date).toISOString().slice(0, 10) !== ownership_transfer_date)
      throw invalidSourceRecord;
    const sale = await emit('sales_history', 'sales_history_' + i, { ownership_transfer_date })
    await link('property_has_sales_history', 'property', sale)
    const deed = {}
    if (instrument && instrument !== '-') deed.instrument_number = instrument
    const parts = volumePage.match(/^(\d+)\s*\/\s*(\d+)$/)
    if (parts) [deed.volume, deed.page] = parts.slice(1)
    if (Object.keys(deed).length) {
      const ref = await emit('deed', 'deed_' + i, deed)
      await link('sales_history_has_deed', sale, ref)
      await link('deed_has_file', ref, 'file')
    }
    for (const party of new Set([buyer, seller])) await owners(party, sale)
  }
  function amount(text) {
    const value = clean(text).replace(/[$,]/g, '')
    return /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : null
  }
  const years = new Map()
  function annual(year) {
    if (!/^\d{4}$/.test(year)) throw invalidSourceRecord;
    if (!years.has(year))
      years.set(year, {
        tax_year: Number(year),
        property_building_amount: null,
        period_start_date: null,
        period_end_date: null,
        monthly_tax_amount: null,
      })
    return years.get(year)
  }
  function assign(tax, key, value) {
    if (value == null) return
    if (tax[key] != null && tax[key] !== value) throw invalidSourceRecord;
    tax[key] = value
  }
  function values(table) {
    for (const row of rows(table, 'tblValueHistoryDataRP')) {
      if (!row.slice(1).some((v) => amount(v) != null)) continue
      if (row.length !== 12) throw invalidSourceRecord;
      const tax = annual(row[0])
      for (const [column, field] of [
        [1, 'property_building_amount'],
        [2, 'property_land_amount'],
        [3, 'property_market_value_amount'],
        [5, 'agricultural_valuation_amount'],
        [9, 'homestead_cap_loss_amount'],
        [11, 'property_assessed_value_amount'],
      ]) {
        const value = amount(row[column])
        if (value != null) assign(tax, field, Math.abs(value))
      }
    }
    const current = cell(table, 'tdVITitle').slice(0, 4)
    for (const [label, field] of [
      ['TotalImprovementMV', 'property_building_amount'],
      ['TotalLandMV', 'property_land_amount'],
      ['TotalMV', 'property_market_value_amount'],
      ['AgUse', 'agricultural_valuation_amount'],
      ['HomesteadCapLoss', 'homestead_cap_loss_amount'],
      ['TotalAssessedValueRP', 'property_assessed_value_amount'],
    ]) {
      const value = amount(cell(table, 'tdVI' + label))
      if (value != null) assign(annual(current), field, Math.abs(value))
    }
    return current
  }
  const current = values($)
  const jurisdictionLinks = []
  const districts = $('#tblEntitiesAndExemptionsData tr').toArray().map(r => fields($, r))
  for (const [label, codes, deduction, taxable, rate] of districts) {
    if (!label || label === 'TOTALS') continue
    const match = label.match(/^([A-Z0-9]+)\s*-\s*(.+)$/)
    if (!match) throw Error('Unexpected appraisal district row')
    const [, code, jurisdiction_name] = match
    const jurisdiction_type = { GWI: 'County', RFM: 'County', J01: 'Community College District' }[code] ??
      (/ ISD$/i.test(jurisdiction_name) ? 'Independent School District' :
        /^City of /i.test(jurisdiction_name) ? 'Municipal' : /^W/.test(code) ? 'Water District' :
          /\bMUD\b/i.test(jurisdiction_name) ? 'Utility District' : /\bESD\b/i.test(jurisdiction_name) ? 'Special District' : null)
    const district = await emit('tax_jurisdiction', 'tax_jurisdiction_' + code.toLowerCase(), {
      jurisdiction_name, jurisdiction_type,
    })
    const detail = { tax_year: Number(current), exemption_type: { HS: 'Homestead', DV: 'Wid/Vet/Dis', OA: 'Senior' }[codes] ?? null }
    assign(detail, 'exemption_value', amount(deduction))
    assign(detail, 'taxable_value_amount', amount(taxable))
    assign(detail, 'tax_rate', amount(rate))
    if (detail.exemption_type || Object.keys(detail).length > 2) {
      const record = await emit('tax_exemption', 'tax_exemption_' + code.toLowerCase(), detail)
      await link('tax_jurisdiction_has_tax_exemption', district, record)
    }
    if (codes?.includes(',')) {
      for (const item of codes.split(/,\s*/)) {
        const category = { HS: 'Homestead', DV: 'Wid/Vet/Dis', OA: 'Senior' }[item]
        if (!category) continue
        const part = await emit('tax_exemption', 'tax_exemption_' + code.toLowerCase() + '_' + item.toLowerCase(), {
          tax_year: Number(current), exemption_type: category,
        })
        await link('tax_jurisdiction_has_tax_exemption', district, part)
      }
    }
    jurisdictionLinks.push(district)
    annual(current)
  }
  // A WCAD improvement is an appraised building, with subordinate
  // components. A fireplace count is not square footage.
  const buildings = $('table[id^="tblImprovementTable"]').toArray()
  if (buildings.length === 1 && /Residential Single Family/i.test($(buildings[0]).text())) {
    const summary = fields($, $(buildings[0]).find('tr').last())
    const mainArea = Number(summary[4]?.replace(/,/g, '').match(/^\d+/)?.[0])
    const components = $('.segmentTableColumn1.table-responsive-cell')
      .toArray()
      .map((cell) => {
        const row = $(cell).parent()
        const [index, type, year, area] = fields($, row)
        const details = {}
        row
          .next()
          .find('.segmentDetailFieldLabel')
          .each((_, label) => {
            details[clean($(label).text())] = clean($(label).next().text())
          })
        return {
          index,
          type,
          year: /^\d{4}$/.test(year) ? Number(year) : null,
          area: /^[\d,]+$/.test(area) ? Number(area.replace(/,/g, '')) : null,
          details,
        }
      })
    const base = components.find((r) => r.type === 'Main Area')
    if (components.filter(r => r.type === 'Main Area').length !== 1 || components.filter(r => r.type === 'Second Floor').length > 1)
      throw invalidSourceRecord;
    const upperFloor = components.find((r) => r.type === 'Second Floor')
    if (
      !base?.year ||
      !base.area ||
      !/Residential Single Family/i.test(summary[2]) ||
      base.area + (upperFloor?.area ?? 0) !== mainArea
    )
      throw invalidSourceRecord;
    const detail = base.details
    const structure = {
      ...blankStructure(),
      number_of_stories: upperFloor ? 2 : 1,
      finished_base_area: base.area,
      finished_upper_story_area: upperFloor?.area ?? null,
      foundation_type: /^SLB \(Slab\)/.test(detail.Foundation) ? 'Slab on Grade' : null,
      roof_design_type: { HP: 'Hip', GBL: 'Gable' }[detail['Roof Style']] ?? null,
      exterior_wall_material_primary: detail['Ext. Finish'] === 'BV' ? 'Brick' : null,
    }
    await emit('structure', 'structure', structure)
    if (detail['Heat and AC'] === 'CHCA') {
      await emit('utility', 'utility', {
        ...blankUtility(),
        heating_system_type: 'Central',
        cooling_system_type: 'CentralAir',
      })
      await link('property_has_utility', 'property', 'utility')
    }
    await link('property_has_structure', 'property', 'structure')
    // Use the appraisal distinction between main living area and accessory spaces
    // for finished area. A generic Garage does not establish attachment.
    // Main area is measured at the exterior walls. Garage and porch areas
    // are separate segments and are never added to the living area.
    async function layout(index, type, year, size, exterior, finished) {
      const name = 'layout_' + index.replace(/\./g, '_')
      await emit('layout', name, {
        ...blankLayout(),
        building_number: 1,
        space_type_index: index,
        space_type: type,
        built_year: year,
        size_square_feet: size,
        is_exterior: exterior,
        is_finished: finished,
      })
      await link('property_has_layout', 'property', name)
      await link('layout_has_structure', name, 'structure')
      if (index !== '1') await link('layout_has_layout', 'layout_1', name)
    }
    await layout('1', 'Building', base.year, mainArea, false, true)
    for (const part of components) {
      const space = {
        'Main Area': 'Floor',
        'Second Floor': 'Floor',
        'Open Porch': 'Open Porch',
        'Enclosed Porch': 'Enclosed Porch',
        Patio: 'Patio',
        'Covered Patio': 'Patio',
        Garage: null,
        'Detached Garage': 'Detached Garage',
        Carport: 'Carport',
        Deck: 'Deck',
      }[part.type]
      if (!space && part.type !== 'Garage') continue
      await layout(
        '1.' + part.index,
        space,
        part.year,
        part.area,
        /Porch|Patio|Deck|Carport/.test(space),
        space === 'Floor',
      )
    }
    if (/^[1-9]\d?$/.test(detail.Bedrooms)) {
      for (let n = 1; n <= Number(detail.Bedrooms); n++)
        await layout('1.' + base.index + '.' + n, 'Bedroom', null, null, false, true)
    }
  }
  await link('property_has_parcel', 'property', 'parcel')
  const land = clean($('[id$="_View_tblLandSegmentsData"] .totalsText').text()).match(
    /([\d,]+) Sq\. ft\s*\/\s*([\d.]+) acres/i,
  )
  if (land) {
    const acres = Number(land[2])
    await emit('lot', 'lot', {
      ...blankLot(),
      lot_area_sqft: Number(land[1].replace(/,/g, '')),
      lot_size_acre: acres,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    })
    await link('property_has_lot', 'property', 'lot')
  }
  for (const [year, record] of years) {
    const name = await emit('tax', 'tax_' + year, record)
    await link('property_has_tax', 'property', name)
    if (year === current) for (const district of jurisdictionLinks) await link('tax_has_tax_jurisdiction', name, district)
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
