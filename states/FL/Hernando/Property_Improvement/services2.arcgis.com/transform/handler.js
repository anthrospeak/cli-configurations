const emptyLayout = {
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
const emptyStructure = {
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
const layer =
  'https://services2.arcgis.com/x5zvhhxfUuRDntRe/arcgis/rest/services/Parcels/FeatureServer/0/query'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function where(id) {
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9]{3} [A-Z0-9]{3} [A-Z0-9]{2} [A-Z0-9]{4} [A-Z0-9]{4} [A-Z0-9]{4}$/.test(id)
  )
    throw Error('Expected formatted Hernando parcel number as text')
  return "PARCEL_NUMBER='" + id + "' AND CONFIDENTIAL='N'"
}
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one public parcel')
  const a = data.features[0].attributes
  if (a.PARCEL_NUMBER !== id || a.STCOFIPS !== '12053' || a.CONFIDENTIAL !== 'N')
    throw Error('Parcel or county mismatch')
  const line = ['HOUSENO', 'PREDIR', 'STREET', 'STRTYPE', 'SUFFDIR']
    .map((k) => clean(a['SITUS_' + k]))
    .filter(Boolean)
    .join(' ')
  if (
    !(a.SITUS_HOUSENO > 0) ||
    !clean(a.SITUS_STREET) ||
    !clean(a.SITUS_CITY) ||
    !/^\d{5}$/.test(clean(a.SITUS_ZIP5)) ||
    clean(a.SITUS_SECTYPE) ||
    clean(a.SITUS_SECLOC) ||
    clean(a.SITUS_ADDRESS) !== line
  )
    throw Error('Incomplete, conflicting or multi-unit situs')
  return a
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name)?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.PARCEL_NUMBER
  const query = request('source')
  if (query?.method !== 'GET' || query.url !== layer || query.multiValueQueryString?.where?.[0] !== where(id))
    throw Error('Unmatched parcel request')
  const a = parcel(data, id)
  const suffix = clean(a.SITUS_STRTYPE)
  const address = {
    street_number: String(a.SITUS_HOUSENO),
    street_name: clean(a.SITUS_STREET),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: clean(a.SITUS_PREDIR) || null,
    street_post_directional_text: clean(a.SITUS_SUFFDIR) || null,
    city_name: clean(a.SITUS_CITY),
    postal_code: clean(a.SITUS_ZIP5),
    plus_four_postal_code: clean(a.SITUS_ZIP4) || null,
    county_name: 'Hernando',
    state_code: 'FL',
    country_code: 'US',
    unit_identifier: null,
    route_number: null,
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function evidence(capture, name) {
    await writeJson(name, request(capture))
    await link('source_http_request_has_source_document', name, input.capture_documents[capture])
  }
  async function emit(type, value, name = type, source = 'source_http_request') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }
  await evidence('source', 'source_http_request')
  await emit('normalized_address', address)
  const built =
    a.STRUCT1_ACT_YEAR > 1700 && a.STRUCT1_ACT_YEAR <= a.CER_ROLL_YEAR ? a.STRUCT1_ACT_YEAR : undefined
  const home = a.CER_DOR_CODE === 1
  const legal = [a.LEGAL1, a.LEGAL2, a.LEGAL3, a.LEGAL4].map(clean).filter(Boolean).join(' ')
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
    subdivision: /\bUNIT \d+$/.test(clean(a.LEGAL1)) ? clean(a.LEGAL1) : undefined,
    property_usage_type: home ? 'Residential' : undefined,
    property_structure_built_year: built,
    number_of_units: a.CER_RESID_UNITS || undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await emit('parcel', { parcel_identifier: id })
  // The public view describes structure 1. Its base and auxiliary areas must reconcile.
  if (
    home &&
    built &&
    a.STRUCTURE_COUNT === 1 &&
    a.STRUCT1_BASE_SQFT > 0 &&
    Number.isInteger(a.STRUCT1_AUX_SQFT) &&
    a.STRUCT1_AUX_SQFT >= 0 &&
    a.STRUCT1_BASE_SQFT + a.STRUCT1_AUX_SQFT === a.CER_STRU_SQFT
  ) {
    await emit('property_improvement', {
      improvement_type: 'ResidentialConstruction',
      improvement_status: null,
      contractor_type: null,
      completion_date: null,
    })
    await link('property_has_property_improvement', 'property', 'property_improvement')
    await emit('layout', {
      ...emptyLayout,
      space_type: 'Building',
      space_type_index: '1',
      built_year: built,
      is_finished: true,
      is_exterior: false,
      size_square_feet: a.STRUCT1_BASE_SQFT,
      total_area_sq_ft: a.CER_STRU_SQFT,
    })
    await emit('structure', { ...emptyStructure, number_of_buildings: a.STRUCTURE_COUNT })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
    await link('property_improvement_has_layout', 'property_improvement', 'layout')
    await link('property_improvement_has_structure', 'property_improvement', 'structure')
  } else throw Error('Expected one assessed home with consistent area and year')
}
