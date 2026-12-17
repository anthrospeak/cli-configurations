export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = input.captures.captures.find(c => c.name === 'parcel').request
  const features = JSON.parse(await readCapture('parcel')).features
  const row = features[0].attributes
  const id = row.PARCEL_ID
  if (features.length !== 1 || +row.CO_NO !== 63 || !/^\d{18}$/.test(id) ||
      request.multiValueQueryString.where[0] !== "CO_NO=63 AND PARCEL_ID='" + id + "'") {
    throw Error('Parcel mismatch')
  }
  // DOR 001 is single family. The roll reports a building year, not a permit or completion day.
  if (row.DOR_UC !== '001' || +row.NO_BULDNG !== 1 || !(row.TOT_LVG_AR > 0) ||
      !Number.isInteger(row.ACT_YR_BLT) || row.ACT_YR_BLT < 1800 || !(row.ACT_YR_BLT <= row.ASMNT_YR)) {
    throw Error('Expected one single-family building with an actual year built and living area')
  }
  const site = address(row.PHY_ADDR1, row.PHY_CITY + ' FL ' + row.PHY_ZIPCD)
  if (!site.street_number || !site.street_name || !site.postal_code) throw Error('Incomplete building address')
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  await writeJson('address', site)
  await writeJson('parcel', { parcel_identifier: id })
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'Building',
    property_legal_description_text: row.S_LEGAL?.trim() || null,
    property_usage_type: 'Residential',
    build_status: 'Improved',
    subdivision: /^(.+?)\s+PB\s+\d+\b/i.exec(row.S_LEGAL?.trim())?.[1],
    property_structure_built_year: row.ACT_YR_BLT,
  })
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  })
  await writeJson('layout', buildingLayout(row.ACT_YR_BLT, row.TOT_LVG_AR))
  await writeJson('structure', buildingStructure(+row.NO_BULDNG))
  await link('property_improvement_has_layout', 'property_improvement', 'layout')
  await link('property_improvement_has_structure', 'property_improvement', 'structure')
  await link('property_improvement_has_address', 'property_improvement', 'address')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  for (const entity of ['property_improvement', 'parcel', 'property', 'layout', 'structure']) {
    await link(entity + '_has_source_http_request', entity, 'source_http_request')
  }
}

function address(line, cityZip) {
  const city = /^(.+?)[ ,]+FL[ ,]+(\d{5})(?:-(\d{4}))?$/.exec(cityZip.toUpperCase())
  const parts = line.trim().toUpperCase().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffixes = ['St', 'Ave', 'Blvd', 'Cir', 'Ct', 'Dr', 'Hwy', 'Ln', 'Pkwy', 'Pl', 'Rd', 'Ter', 'Trl', 'Way']
  const suffix = parts.length > 1 && suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  return {
    county_name: 'Polk', state_code: 'FL', country_code: 'US',
    city_name: city?.[1] || null, postal_code: city?.[2] || null, plus_four_postal_code: city?.[3] || null,
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: parts.some(p => direction.test(p)) ? null : parts.join(' ') || null,
    street_suffix_type: suffix || null, unit_identifier: null, route_number: null,
  }
}

function buildingLayout(year, area) {
  return {
    space_type: 'Building',
    space_type_index: '1',
    flooring_material_type: null,
    size_square_feet: null,
    has_windows: null,
    window_design_type: null,
    window_material_type: null,
    window_treatment_type: null,
    is_finished: true,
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
    is_exterior: false,
    pool_condition: null,
    pool_surface_type: null,
    pool_water_quality: null,
    built_year: year,
    livable_area_sq_ft: area,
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
