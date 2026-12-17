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
  const typeCode = suffixes.find((s) => s.toUpperCase() === type)
  const dir = text(direction)?.toUpperCase() ?? null
  const missing =
    /^(?:UNKNOWN|UNASSIGNED|NONE|NULL|N\/?A|NOT AVAILABLE|VACANT|NO ADDRESS|UNNAMED|TBD|PRIVATE|ADDRESS NOT ASSIGNED)$|PROTECTED|GOV\.? CODE/
  if (
    !/^[1-9]\d*[A-Z]?$/.test(text(number) ?? '') ||
    !street ||
    !/[A-Z0-9]/.test(street) ||
    missing.test(street) ||
    /#|\b(?:APT|UNIT|SUITE|STE|E|N|NE|NW|S|SE|SW|W)\b/.test(street) ||
    (dir && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(dir)) ||
    (type && !typeCode) ||
    !town ||
    !/^[A-Z][A-Z '-]*$/.test(town) ||
    missing.test(town) ||
    !postal ||
    !/^9[0-6]\d{3}$/.test(postal[1])
  )
    throw Error('Incomplete or unsupported property situs')
  return {
    street_number: text(number),
    street_pre_directional_text: dir,
    street_name: street,
    street_suffix_type: typeCode ?? null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: town,
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal[1],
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
  const [capture] = input.captures.captures
  const { url, method, json } = capture.request
  const p = report.parcelMainData?.[0]
  const apn = p?.f_PARCEL_NBR
  if (
    input.captures.captures.length !== 1 ||
    capture.name !== 'report' ||
    method !== 'POST' ||
    url !== 'https://arcportal.sbcounty.gov:2031/api/SQLData/SQLGatherParcelReportDataFromAPN' ||
    report.parcelMainData?.length !== 1 ||
    typeof apn !== 'string' ||
    !/^\d{9}0000$/.test(apn) ||
    apn !== json?.apn
  )
    throw Error('Missing, ambiguous or mismatched assessor parcel')
  // Street fractions, qualifiers and unit identifiers cannot be silently
  // discarded. The legal unit may not be a postal unit.
  if (
    p.f_ADDR_TYPE !== 'ST' ||
    p.f_STATE !== 'CA' ||
    [p.f_STREET_FRA, p.f_STREET_QUAL, p.p_LEGL_UNIT, p.f_UNIT, p.f_UNIT_NBR, p.f_APT].some(text)
  )
    throw Error('Unsupported assessor situs or unit')
  const situs = address(
    p.f_STREET_NBR,
    p.f_STREET_DIR,
    p.f_STREET_NAME,
    p.f_STREET_SUFF,
    p.f_CITY,
    p.f_ZIP_CODE,
  )
  // Use the actual construction year on the active SFR, never the effective
  // valuation year, a roll change or an inferred permit/inspection date.
  const homes = report.sfrCharacteristicsList.filter(
    (row) => row.sfr_SFRS_PARCEL_NBR === apn && row.sfr_SFRS_THRU === '',
  )
  if (homes.length !== 1) throw Error('Expected one current single-family dwelling')
  const home = homes[0]
  const year = text(home.sfr_SFRS_CONST_YEAR)
  if (
    !/^(?:18|19|20)\d{2}$/.test(year) ||
    !Number.isSafeInteger(Number(home.sfr_SFRS_SIZE)) ||
    Number(home.sfr_SFRS_SIZE) <= 0
  ) {
    throw Error('Missing residential construction year or size')
  }
  // Assessor component sizes are unweighted square feet. The separate
  // valuation factors and replacement costs do not describe areas or fees.
  const size = (field) => {
    const raw = text(home['sfr_SFRS_' + field])
    return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null
  }
  const area = size('SIZE')
  const floors = [1, 2, 3].map((i) => size('FLR' + i + '_SIZE'))
  const additions = [1, 2, 3].map((i) => size('ADD' + i + '_SIZE'))
  const sum = (values) => values.reduce((total, value) => total + value, 0)
  const accounted =
    area > 0 &&
    [...floors, ...additions].every((n) => n != null) &&
    sum(floors) + sum(additions) === area
  const req = await source('report')
  const publicText = (value) => (/protected|gov\.? code/i.test(value) ? null : text(value))
  const parcel_identifier = apn.slice(0, 9)
  await writeJson('parcel', { parcel_identifier })
  const lands = (report.landCharacteristicsList ?? []).filter(
    (row) => row.lc_LAND_PARCEL_NBR === apn && row.lc_LAND_THRU === '',
  )
  const land = lands.length === 1 ? lands[0] : null
  const tract = p.p_LEGL_TRC_MAP_IND === 'T' && publicText(p.p_LEGL_TRACT)
  const residential = /^0510\s*\|\s*SFR$/i.test(text(p.p_USE_CODE))
  await writeJson('property', {
    parcel_identifier,
    property_type: 'Building',
    property_legal_description_text: publicText(p.p_LEGL_LEGAL_DESC),
    ...(residential && { property_usage_type: 'Residential' }),
    build_status: 'Improved',
    property_structure_built_year: Number(year),
    ...(tract && { subdivision: 'Tract ' + tract }),
    zoning: publicText(land?.lc_LAND_ZONING),
  })
  await writeJson('normalized_address', situs)
  await writeJson('file', {
    name: 'San Bernardino County public assessor parcel report',
    original_url: url,
  })
  await link('file_has_source_http_request', 'file', req)
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_action: null,
    improvement_status: null,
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

  const pool = text(home.sfr_SFRS_POOL_TYPE)
  const heatedPool = /\|\s*HEATED POOL WITH SPA$/i.test(pool)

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
  // The floor sizes establish stories, not finish condition.
  if (accounted && floors[0] && (!floors[2] || floors[1]))
    structure.number_of_stories = floors.filter(Boolean).length
  const roof = text(home.sfr_SFRS_ROOF_TYPE)
  if (/\|\s*TILE$/i.test(roof)) structure.roof_material_type = 'Tile'
  if (/\|\s*WOOD SHINGLE OR SHAKE$/i.test(roof)) structure.roof_material_type = 'Wood'
  if (/\|\s*BUILT UP, COMPOSITION$/i.test(roof)) structure.roof_material_type = 'Composition'
  if (Object.values(structure).some((value) => value !== null)) {
    await writeJson('structure', structure)
    await link('property_improvement_has_structure', 'property_improvement', 'structure')
    await link('structure_has_source_http_request', 'structure', req)
  }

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

  // Layout requires finish and exterior flags which the assessor does
  // not report. Existing features do not establish a permit or project status.
  async function feature(name, type, action) {
    await writeJson(name, {
      improvement_type: type,
      improvement_action: action,
      improvement_status: null,
      completion_date: null,
      contractor_type: null,
    })
    await link('property_has_property_improvement', 'property', name)
    await link('property_improvement_has_file', name, 'file')
    await link('property_improvement_has_source_http_request', name, req)
  }
  if (additions.some((n) => n > 0))
    await feature('property_improvement_addition', 'BuildingAddition', 'Addition')
  if (heatedPool || /\|\s*SPA$/i.test(pool))
    await feature('property_improvement_pool_spa', 'PoolSpaInstallation', null)
}
