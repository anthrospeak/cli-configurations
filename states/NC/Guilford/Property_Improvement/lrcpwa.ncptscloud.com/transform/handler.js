const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const title = (s) => (s ? s.toLowerCase().replace(/(^|[ '-])[a-z]/g, (c) => c.toUpperCase()) : null)

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const captures = input.captures.captures
  const request = (name) => captures.find((c) => c.name === name).request
  const json = async (name) => JSON.parse(await readCapture(name))
  const key = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function entity(type, data, name = type, source = 'parcel') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }

  const p = await json('parcel')
  const id = p.pin + '-' + p.pinExt
  const search = await json('search')
  const rows = search.results.filter((r) => r.formattedPin?.replace(/-/g, '') === p.pin)
  const land = 'https://lrcpwa.ncptscloud.com/api/'
  if (
    request('search').url !== land + 'SimpleParcelSearch' ||
    request('parcel').url !== land + 'getParcelDetails' ||
    request('search').multiValueQueryString.query[0] !== id ||
    request('parcel').multiValueQueryString.ParcelId[0] !== p.id ||
    p.parcelId !== p.reid ||
    rows.length !== 1 ||
    p.reid !== rows[0].reid ||
    rows[0].id !== p.id ||
    search.totalCount !== search.results.length ||
    rows[0].propertyAddress1 !== p.propertyAddress1 ||
    rows[0].propertyAddress2 !== p.propertyAddress2 ||
    p.physicalAddressState !== 'NC' ||
    !p.physicalAddressStreetNumber ||
    !p.physicalAddressStreetName ||
    !p.physicalAddressCity ||
    !/^\d{5}$/.test(p.physicalAddressZip) ||
    p.isPending ||
    p.nonMappedParcels?.length
  )
    throw Error('Unverified Guilford parcel')
  const locality = [p.physicalAddressCity, p.physicalAddressState, p.physicalAddressZip].join(' ')
  if (clean(p.propertyAddress2).replace(/-\d{4}$/, '') !== clean(locality))
    throw Error('Conflicting locality')
  const street = [
    p.physicalAddressStreetNumber,
    p.physicalAddressDirectionPrefix,
    p.physicalAddressStreetName,
    p.physicalAddressStreetType,
    p.physicalAddressDirectionSuffix,
    p.physicalAddressStreetMisc,
  ]
    .filter(Boolean)
    .join(' ')
  if (
    clean(street) !== clean(p.propertyAddress1) ||
    clean(street) !== clean(p.locationAddress) ||
    (p.physicalAddressStreetMisc && !/^(?:UNIT |APT |#)[A-Z0-9-]+$/.test(p.physicalAddressStreetMisc))
  )
    throw Error('Conflicting or incomplete street or unit')
  const address = {
    street_number: String(p.physicalAddressStreetNumber),
    street_name: clean(p.physicalAddressStreetName),
    street_pre_directional_text: p.physicalAddressDirectionPrefix || null,
    street_post_directional_text: p.physicalAddressDirectionSuffix || null,
    street_suffix_type: title(p.physicalAddressStreetType),
    route_number: null,
    unit_identifier: p.physicalAddressStreetMisc?.replace(/^(UNIT |APT |#)/, '') || null,
    city_name: clean(p.physicalAddressCity),
    county_name: 'Guilford',
    state_code: 'NC',
    country_code: 'US',
    postal_code: p.physicalAddressZip,
    plus_four_postal_code: p.physicalAddressPlus || null,
  }
  await entity('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', key('search'))
  return { p, id, address, entity, link, request, captures, json, key }
}

function blanks(fields) {
  return Object.fromEntries(fields.split(/\s+/).map((k) => [k, null]))
}

function building(p) {
  if (p.buildings.length !== 1 || p.sectionBuildings.length)
    throw Error('Expected one residential building card')
  const b = p.buildings[0]
  if (
    !/SFR|TOWNHOME|DUPLEX|TRIPLEX/.test(b.description) ||
    clean(b.address) !== clean(p.propertyAddress1) ||
    !/^[12]\d{3}$/.test(b.yearBuilt) ||
    !(b.heatedArea > 0) ||
    b.additionCount !== b.additions.length
  )
    throw Error('Incomplete or mismatched residential building')
  return b
}

function layout(b, index, type, finished, exterior, area = null) {
  return {
    ...blanks(
      'flooring_material_type has_windows window_design_type window_material_type window_treatment_type furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues pool_condition pool_surface_type pool_water_quality',
    ),
    space_type: type,
    space_type_index: String(index),
    building_number: b.buildingCardNumber,
    is_finished: finished,
    is_exterior: exterior,
    size_square_feet: area,
  }
}

function structure(b) {
  const sum = (pattern) => {
    const rows = b.additions.filter((a) => pattern.test(a.code))
    return rows.length ? rows.reduce((n, a) => n + a.area, 0) : null
  }
  const upper = sum(/^FUS/)
  const basement = sum(/^FBM/)
  const unfinished = sum(/^UBM/)
  const data = {
    ...blanks(
      'architectural_style_type attachment_type exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    ),
    number_of_stories: Number(/^(\d+(?:\.\d+)?) STORY$/.exec(b.style)?.[1]) || null,
    exterior_wall_material_primary:
      { 'FACE BRK': 'Brick', STUCCO: 'Stucco', 'WOOD SIDING': 'Wood Siding' }[b.exterior] ?? null,
    finished_upper_story_area: upper,
    finished_basement_area: basement,
    unfinished_basement_area: unfinished,
    unfinished_upper_story_area: sum(/^(UAT|UUS)/),
  }
  if (b.mainBodyFootprintArea + (upper || 0) + (basement || 0) === b.heatedArea)
    data.finished_base_area = b.mainBodyFootprintArea
  if (unfinished || basement)
    data.foundation_type =
      (unfinished || 0) + (basement || 0) === b.mainBodyFootprintArea
        ? 'Full Basement'
        : 'Partial Basement'
  if (/TOWNHOME/.test(b.description)) data.attachment_type = 'Attached'
  return data
}

async function construction({ p, entity, link }, county) {
  const b = building(p)
  const done = Number(b.percentComplete) === 100
  if (!done) throw Error('Expected completed construction')
  await entity('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_status: 'Completed',
    contractor_type: null,
    completion_date: null,
  })
  await entity('layout', {
    ...layout(b, 1, 'Building', true, false),
    heated_area_sq_ft: b.heatedArea,
    built_year: Number(b.yearBuilt),
  })
  await entity('structure', {
    ...structure(b),
    number_of_buildings:
      1 + p.miscImprovements.filter((m) => ['STORAGE BUILDING', 'GARAGE'].includes(m.item)).length,
  })
  await entity('utility', {
    ...blanks(
      'public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
    ),
    cooling_system_type: b.airConditioning === 'CENTRAL' ? 'CentralAir' : null,
    heating_system_type:
      { 'HEAT PUMP': 'HeatPump', BASEBOARD: 'Baseboard', 'FORCED AIR-DUCTED': 'Central' }[b.heating] ??
      null,
    plumbing_fixture_count: b.totalFixtures,
  })
  if (county) {
    await link('property_has_property_improvement', 'property', 'property_improvement')
    for (const type of ['layout', 'structure', 'utility'])
      await link('property_has_' + type, 'property', type)
    for (const type of ['structure', 'utility']) await link('layout_has_' + type, 'layout', type)
  } else {
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
    for (const type of ['layout', 'structure', 'utility'])
      await link('property_improvement_has_' + type, 'property_improvement', type)
  }
  return b
}

// A single assessor building card, not a permit. Its accessory spaces and
// auxiliary structures are enumerated through County's plural layout edges.
export async function handler(helpers) {
  const ctx = await context(helpers)
  await ctx.entity('parcel', { parcel_identifier: ctx.id })
  await construction(ctx, false)
}
