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

function street(line, city, zip, plus = null) {
  const tokens = upper(line).split(' ')
  const unit = /^(?:APT|UNIT|STE|#)$/.test(tokens[tokens.length - 2]) ? tokens.splice(-2)[1] : null
  const number = tokens.shift()
  const direction = /^(N|S|E|W|NW|NE|SE|SW)$/
  const pre = direction.test(tokens[0]) ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffix =
    'Dr Ln Ct St Ave Blvd Cv Cir Pl Pkwy Ter Way Rd Loop Path Trl Pass Bnd Pt Run Xing Hwy Sq Grv Park Rdg'
      .split(' ')
      .find((t) => t.toUpperCase() === tokens[tokens.length - 1])
  if (suffix && tokens.length > 1) tokens.pop()
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !tokens.length ||
    tokens.some((t) => direction.test(t) || /^(?:APT|UNIT|STE|#)/.test(t))
  )
    throw Error('Ambiguous street or unit')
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

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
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
  const gis = JSON.parse(await readCapture('gis'))
  const a = gis.features?.[0]?.attributes
  const id = a?.PropertyID
  const seed =
    input.parcel?.parcel_identifier ?? input.parcel?.parcel_id ?? input.captures.request_identifier
  if (seed && String(seed) !== id) throw Error('Seed parcel does not match WCAD PropertyID')
  const $ = cheerio.load(await readCapture('card'))
  const site = upper(a?.SITEADDRESS).match(/^(.+), ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/)
  if (
    gis.exceededTransferLimit ||
    gis.features?.length !== 1 ||
    !/^\d+$/.test(id) ||
    requests.gis.multiValueQueryString?.where?.join() !== "PropertyID='" + id + "'" ||
    !/^R\d+$/.test(a.PARCELID) ||
    !requests.card.url.endsWith('/' + a.PARCELID) ||
    cell($, 'tdPropertyID') !== a.PARCELID ||
    cell($, 'tdGIPropertyStatus') !== 'Active' ||
    !site ||
    a.UNIT ||
    upper(cell($, 'tdPropertyAddress')) !== site[0]
  )
    throw Error('WCAD ID or situs mismatch')
  const supplied = input.address?.full_address || input.address?.unnormalized_address
  if (supplied && upper(supplied) !== site[0] && upper(supplied) !== site[1])
    throw Error('Conflicting seed address')
  const address = street(site[1], site[2], site[3], site[4])
  if (address.unit_identifier) throw Error('Unit collateral needs independent identification')
  await emit('normalized_address', 'normalized_address', address, 'gis')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'gis')
  // A WCAD improvement is an appraised building, with subordinate
  // components. A fireplace count is not square footage.
  const buildings = $('table[id^="tblImprovementTable"]').toArray()
  if (buildings.length !== 1) throw Error('Expected a single WCAD residential improvement')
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
  const upperFloor = components.find((r) => r.type === 'Second Floor')
  if (
    !base?.year ||
    !base.area ||
    !/Residential Single Family/i.test(summary[2]) ||
    base.area + (upperFloor?.area ?? 0) !== mainArea
  )
    throw Error('Incomplete or inconsistent WCAD building')
  const improvement = await emit('property_improvement', 'property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  })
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
    await link('property_improvement_has_utility', improvement, 'utility')
  }
  await link('property_improvement_has_structure', improvement, 'structure')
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
    // The improvement group permits only one direct layout link.
    if (index === '1') await link('property_improvement_has_layout', improvement, name)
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
      Garage: 'Attached Garage',
      'Detached Garage': 'Detached Garage',
      Carport: 'Carport',
      Deck: 'Deck',
    }[part.type]
    if (!space) continue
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
  await link('parcel_has_property_improvement', 'parcel', improvement)
  await link('property_improvement_has_address', improvement, 'normalized_address')
  const file = await emit('file', 'file', {
    name: 'WCAD appraisal improvement schedule',
    original_url: requests.card.url,
  })
  await link('property_improvement_has_file', improvement, file)
}
