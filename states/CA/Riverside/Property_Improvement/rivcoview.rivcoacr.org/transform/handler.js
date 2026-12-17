async function situs(readCapture, id, request, reportedStreet) {
  const filter = request?.multiValueQueryString?.where
  if (
    request?.method !== 'GET' ||
    request.url !==
      'https://gis.conserveriverside.com/arcgis/rest/services/PublicServices/Parcel_Info_Public/FeatureServer/0/query' ||
    filter?.length !== 1 ||
    filter[0] !== "apn='" + id + "'"
  )
    throw Error('Situs request does not identify this parcel')
  const { features, exceededTransferLimit } = JSON.parse(await readCapture('situs'))
  if (exceededTransferLimit || features?.length !== 1 || features[0].attributes.apn !== id)
    throw Error('Mismatched situs parcel')
  const a = features[0].attributes
  const clean = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase() || null
  const direction = (value) =>
    /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(clean(value)) ? clean(value) : null
  const zip = clean(a.zip_code)?.match(/^(\d{5})(?:-?(\d{4}))?$/)
  // Riverside County Road Standards, street name signs, use TR for Trail.
  const suffix = clean(a.street_type) === 'TR' ? 'TRL' : clean(a.street_type)
  const types =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row'.split(
      ' ',
    )
  const city = clean(a.city)
  const number = clean(a.street_number)
  const street = clean(a.street_name)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number ?? '') ||
    !street ||
    /^(UNKNOWN|UNASSIGNED|NONE|N\/A|TBD|0)$/.test(street)
  )
    throw Error('Missing property street in parcel situs')
  const line = [
    number,
    a.street_predirection,
    street,
    a.street_type,
    a.street_suffix,
    a.unit_number,
  ]
    .filter(Boolean)
    .join(' ')
  const normalize = (value) =>
    clean(value)
      ?.replace(/[.#,]/g, ' ')
      .replace(/\b(?:UNIT|APT|SUITE)\s+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  if (clean(reportedStreet) && normalize(reportedStreet) !== normalize(line))
    throw Error('Source street or unit conflicts with parcel situs')
  return {
    street_number: clean(a.street_number),
    street_pre_directional_text: direction(a.street_predirection),
    street_name: clean(a.street_name),
    street_suffix_type: types.find((type) => type.toUpperCase() === suffix) ?? null,
    street_post_directional_text: direction(a.street_suffix),
    unit_identifier: clean(a.unit_number),
    route_number: null,
    city_name: city && /^[A-Z '-]+$/.test(city) ? city : null,
    county_name: 'Riverside',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const rows = JSON.parse(await readCapture('assessment'))
  const request = input.captures.captures.find((entry) => entry.name === 'assessment')?.request
  const id = rows[0]?.Account
  if (
    rows.length !== 1 ||
    !/^\d{9}$/.test(id) ||
    request?.method !== 'POST' ||
    request.url !== 'https://rivcoview.rivcoacr.org/data/ajaxcalls/db/getData.php' ||
    request.body !== 'qtype=assessment_info&field=mv_Location%3APIN&value=' + id
  )
    throw Error('Assessment and requested Riverside APN do not match')

  const row = rows[0]
  const link = (type, from, to) => writeRelationship({ type, name: from + '_has_' + to, from, to })
  await writeJson('source_http_request', request)
  const site = input.captures.captures.find((entry) => entry.name === 'situs')
  await writeJson('source_http_request_situs', site.request)
  if (input.capture_documents) {
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents['assessment'],
    )
    await link(
      'source_http_request_has_source_document',
      'source_http_request_situs',
      input.capture_documents.situs,
    )
  }

  const legal = row.LegalDescription?.trim() || null
  // Restrict extraction to an unambiguous single-lot tract description.
  const plat =
    /^(?:[.\d]+ ACRES (?:M\/L )?IN )?LOT (\d+) MB \d+\/\d+ TR (\d+(?:-\d+)?)(?: & INT IN COMMON AREAS)?$/i.exec(
      legal,
    )
  const buildings = Array.isArray(row.imprv) ? row.imprv : []
  // A separately assessed residential garage is not a second dwelling.
  const candidates = buildings.filter(
    (b) =>
      !Array.isArray(b.details) ||
      !b.details.some(
        (item) => item.label === 'Building Type' && item.value === 'Residential Garage',
      ),
  )
  const building = candidates.length === 1 ? candidates[0] : null
  const detail = (label) => {
    if (!Array.isArray(building?.details)) return null
    const matches = building.details.filter((item) => item.label === label)
    return matches.length === 1 ? matches[0].value : null
  }
  const built = detail('Year Built')
  const type = detail('Building Type')
  const manufactured = /Manufactured Home/i.test(type)
  const dwelling = manufactured || /Single Family Residence/i.test(type)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (plat) property.subdivision = 'TR ' + plat[2]
  if (dwelling) {
    property.property_type = manufactured ? 'ManufacturedHome' : 'SingleFamily'
    property.property_usage_type = 'Residential'
    if (/Double-Wide Manufactured Home/i.test(type))
      property.structure_form = 'ManufacturedHousingMultiWide'
    if (/^[1-9]\d{3}$/.test(built)) {
      property.property_structure_built_year = Number(built)
      property.build_status = 'Improved'
    }
  }

  if (!building || !Array.isArray(building.details))
    throw Error('Expected one unambiguous assessed dwelling')
  if (!property.property_structure_built_year)
    throw Error('Expected an assessed dwelling with a construction year')
  await writeJson('parcel', { parcel_identifier: id })
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request')
  await writeJson('property', property)
  await link('property_has_source_http_request', 'property', 'source_http_request')
  await writeJson('normalized_address', await situs(readCapture, id, site.request, row.address))
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request_situs',
  )
  // No permit, contractor, or exact completion date is inferred from a year.
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  })
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link(
    'property_improvement_has_source_http_request',
    'property_improvement',
    'source_http_request',
  )

  // Layout requires explicit finish and interior/exterior flags.
  // Living area and bedroom totals do not establish both for each space.
  const structure = {
    number_of_buildings: buildings.length,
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
  await writeJson('structure', structure)
  await link('property_improvement_has_structure', 'property_improvement', 'structure')
  await link('structure_has_source_http_request', 'structure', 'source_http_request')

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
  if (detail('Central Cooling') === 'Yes') utility.cooling_system_type = 'CentralAir'
  if (detail('Central Heating') === 'Yes') utility.heating_system_type = 'Central'
  if (detail('Solar') === 'Yes') utility.solar_panel_present = true
  if (detail('Solar') === 'No') utility.solar_panel_present = false
  if (Object.values(utility).some((value) => value !== null)) {
    await writeJson('utility', utility)
    await link('property_improvement_has_utility', 'property_improvement', 'utility')
    await link('utility_has_source_http_request', 'utility', 'source_http_request')
  }
}
