const text = (value) => String(value ?? '').trim() || null

function address(number, direction, name, suffix, city, zip) {
  const street = text(name)?.toUpperCase()
  const town = text(city)?.toUpperCase()
  const type = text(suffix)?.toUpperCase()
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(zip))
  const suffixes =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'.split(
      ' ',
    )
  return {
    street_number: text(number),
    street_pre_directional_text: /^(N|S|E|W|NE|NW|SE|SW)$/.test(text(direction))
      ? text(direction)
      : null,
    street_name: street && !/\b(E|N|NE|NW|S|SE|SW|W)\b/.test(street) ? street : null,
    street_suffix_type: suffixes.find((s) => s.toUpperCase() === type) ?? null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: town && /^[A-Z '-]+$/.test(town) ? town : null,
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    const request = input.captures.captures.find((c) => c.name === name).request
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  const report = JSON.parse(await readCapture('report'))
  const { json } = input.source_http_request
  const apn = json.apn
  const p = report.parcelMainData[0]
  if (
    !/^\d{9}0000$/.test(apn) ||
    !p ||
    report.parcelMainData.some((row) => row.f_PARCEL_NBR !== apn)
  ) {
    throw Error('Report parcel mismatch')
  }
  // Use the actual construction year on the active SFR, never the effective
  // valuation year, a roll change or an inferred permit/inspection date.
  const homes = report.sfrCharacteristicsList.filter(
    (row) => row.sfr_SFRS_PARCEL_NBR === apn && !text(row.sfr_SFRS_THRU),
  )
  if (homes.length !== 1) throw Error('Expected one current single-family dwelling')
  const home = homes[0]
  const year = text(home.sfr_SFRS_CONST_YEAR)
  if (!/^[12]\d{3}$/.test(year) || !(Number(home.sfr_SFRS_SIZE) > 0)) {
    throw Error('Missing residential construction year or size')
  }
  const req = await source('report')
  const publicText = (value) => (/protected|gov\.? code/i.test(value) ? null : text(value))
  const parcel_identifier = apn.slice(0, 9)
  await writeJson('parcel', { parcel_identifier })
  const lands = (report.landCharacteristicsList ?? []).filter(
    (row) => row.lc_LAND_PARCEL_NBR === apn && !text(row.lc_LAND_THRU),
  )
  const land = lands.length === 1 ? lands[0] : null
  const tract = p.p_LEGL_TRC_MAP_IND === 'T' && publicText(p.p_LEGL_TRACT)
  const residential = /^0510\s*\|\s*SFR$/i.test(text(p.p_USE_CODE))
  await writeJson('property', {
    parcel_identifier,
    property_type: 'Building',
    property_legal_description_text: publicText(p.p_LEGL_LEGAL_DESC),
    ...(residential && { property_usage_type: 'Residential', number_of_units: 1 }),
    build_status: 'Improved',
    property_structure_built_year: Number(year),
    ...(tract && { subdivision: 'Tract ' + tract }),
    zoning: publicText(land?.lc_LAND_ZONING),
  })
  await writeJson(
    'normalized_address',
    address(
      p.f_STREET_NBR,
      p.f_STREET_DIR,
      p.f_STREET_NAME,
      p.f_STREET_SUFF,
      p.f_CITY,
      p.f_ZIP_CODE,
    ),
  )
  await writeJson('file', {
    name: 'San Bernardino County public assessor parcel report',
    original_url: input.source_http_request.url,
  })
  await link('file_has_source_http_request', 'file', req)
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_action: 'New',
    improvement_status: 'Completed',
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  for (const entity of ['property_improvement', 'parcel', 'property', 'normalized_address']) {
    await link(entity + '_has_source_http_request', entity, req)
  }

  // Assessor component sizes are unweighted square feet. The separate
  // valuation factors and replacement costs do not describe areas or fees.
  const size = (field) => {
    const value = Number(home['sfr_SFRS_' + field])
    return Number.isSafeInteger(value) && value > 0 ? value : 0
  }
  const area = size('SIZE')
  const floors = [1, 2, 3].map((i) => size('FLR' + i + '_SIZE'))
  const additions = [1, 2, 3].map((i) => size('ADD' + i + '_SIZE'))
  const sum = (values) => values.reduce((total, value) => total + value, 0)
  const accounted = area > 0 && sum(floors) + sum(additions) === area
  const garage = text(home.sfr_SFRS_GARG_CLASS)
  const attached = /\|\s*ATTACHED\b/i.test(garage)
  const detached = /\|\s*DETACHED\b/i.test(garage)
  const garageArea = size('GARG_SQF')
  const pool = text(home.sfr_SFRS_POOL_TYPE)
  const heatedPool = /\|\s*HEATED POOL WITH SPA$/i.test(pool)
  const sequence = size('SEQ')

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
  // A floor belongs to finished dwelling area only when its components
  // reconcile to the reported SFR size, excluding porches and garages.
  if (floors[0] && (!floors[2] || floors[1])) {
    structure.number_of_stories = floors.filter(Boolean).length
    if (accounted) {
      structure.finished_base_area = floors[0]
      if (floors[1]) structure.finished_upper_story_area = floors[1] + floors[2]
    }
  }
  const roof = text(home.sfr_SFRS_ROOF_TYPE)
  if (/\|\s*TILE$/i.test(roof)) structure.roof_material_type = 'Tile'
  if (/\|\s*WOOD SHINGLE OR SHAKE$/i.test(roof)) structure.roof_material_type = 'Wood'
  if (/\|\s*BUILT UP, COMPOSITION$/i.test(roof)) structure.roof_material_type = 'Composition'
  await writeJson('structure', structure)
  await link('property_improvement_has_structure', 'property_improvement', 'structure')
  await link('structure_has_source_http_request', 'structure', req)

  const utility = {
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
  if (/\|\s*CENTRAL$/i.test(home.sfr_SFRS_HEAT)) utility.heating_system_type = 'Central'
  if (/\|\s*REFRIGERATIVE, CENTRAL$/i.test(home.sfr_SFRS_COOL))
    utility.cooling_system_type = 'CentralAir'
  const isPublic = (value) => /\|\s*PUBLIC$/i.test(value)
  if (isPublic(land?.lc_LAND_SEWER)) utility.sewer_type = 'Public'
  if (isPublic(land?.lc_LAND_WATER)) utility.water_source_type = 'Public'
  if (isPublic(land?.lc_LAND_GAS)) utility.public_utility_type = 'NaturalGasAvailable'
  if (Object.values(utility).some((value) => value !== null)) {
    await writeJson('utility', utility)
    await link('property_improvement_has_utility', 'property_improvement', 'utility')
    await link('utility_has_source_http_request', 'utility', req)
  }

  // The group permits a single direct layout relationship. Keep each
  // additional space linked to the same report and building sequence.
  async function space(name, type, index, fields = {}) {
    await writeJson(name, {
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
      space_type: type,
      space_type_index: String(index),
      building_number: sequence || null,
      is_exterior: false,
      is_finished: true,
      ...fields,
    })
    await link('layout_has_source_http_request', name, req)
  }
  await space('layout', 'Building', 1, {
    built_year: Number(year),
    livable_area_sq_ft: area || null,
    ...(accounted &&
      garageArea &&
      (attached || detached) && {
        total_area_sq_ft: area + (attached ? garageArea : 0),
      }),
    ...(heatedPool && { pool_type: 'Heated' }),
  })
  await link('property_improvement_has_layout', 'property_improvement', 'layout')
  if (accounted) {
    for (const [i, sqft] of floors.entries()) {
      if (sqft) await space('layout_floor_' + (i + 1), 'Floor', i + 1, { size_square_feet: sqft })
    }
    for (const [i, sqft] of additions.entries()) {
      if (sqft)
        await space('layout_addition_' + (i + 1), 'Living Area', i + 1, { size_square_feet: sqft })
    }
  }
  const bedrooms = size('NBR_BDRM')
  const baths = Number(home.sfr_SFRS_NBR_BATH)
  if (bedrooms <= 100) {
    for (let i = 1; i <= bedrooms; i++) await space('layout_bedroom_' + i, 'Bedroom', i)
  }
  if (baths > 0 && baths <= 100 && Number.isInteger(baths * 2)) {
    for (let i = 1; i <= Math.floor(baths); i++)
      await space('layout_bathroom_' + i, 'Full Bathroom', i)
    if (baths % 1) await space('layout_half_bathroom', 'Half Bathroom / Powder Room', 1)
  }

  // Existing assessor features establish completed improvements, but
  // contain neither a permit number nor a precise completion date.
  async function feature(name, type, action) {
    await writeJson(name, {
      improvement_type: type,
      improvement_action: action,
      improvement_status: 'Completed',
      completion_date: null,
      contractor_type: null,
    })
    await link('property_has_property_improvement', 'property', name)
    await link('property_improvement_has_file', name, 'file')
    await link('property_improvement_has_source_http_request', name, req)
  }
  if (sum(additions)) await feature('property_improvement_addition', 'BuildingAddition', 'Addition')
  if (heatedPool || /\|\s*SPA$/i.test(pool))
    await feature('property_improvement_pool_spa', 'PoolSpaInstallation', null)
}
