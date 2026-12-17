function layout(space_type, index, fields = {}) {
  return {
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
    ...fields,
    space_type,
    space_type_index: String(index),
  }
}

// SanGIS Parcels dictionary, NUCLEUS codes. Generalized assessor
// zoning can differ from the municipality's current zoning ordinance.
function parcelProperty(row) {
  const property = {
    parcel_identifier: row.apn,
    property_type: 'LandParcel',
    property_legal_description_text: row.legldesc?.trim() || null,
    subdivision: row.subname?.trim() || null,
    number_of_units: Number.isInteger(row.unitqty) && row.unitqty > 0 ? row.unitqty : null,
  }
  if (row.total_lvg_area > 0) property.build_status = 'Improved'

  const zones = {
    '00': 'Unzoned/other',
    10: 'Single family residential (R-1)',
    11: 'Restricted single family residential',
    20: 'Minor multiple (R-2)',
    21: 'Restricted minor multiple residential',
    30: 'Restricted multiple (R-3)',
    31: 'Restricted multi value',
    40: 'Multiple residential (R-4)',
    41: 'Restricted multiple residential',
    50: 'Restricted commercial',
    60: 'Commercial',
    70: 'Industrial (M-zoned)',
    80: 'Agricultural',
    90: 'Special and/or miscellaneous',
  }
  const zone = String(row.nucleus_zone_cd ?? '').trim()
  if (/^\d{2}$/.test(zone) && zones[zone])
    property.zoning = 'Assessor ' + zone + ' - ' + zones[zone]
  const use = String(row.nucleus_use_cd ?? '').trim()
  if (/^(109|11[0-9])$/.test(use)) property.property_usage_type = 'Residential'
  if (use === '115' || use === '119') property.structure_form = 'SingleFamilyDetached'
  return property
}

function address(row) {
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(row.situs_zip?.trim())
  const direction = (value) => (/^(N|NE|E|SE|S|SW|W|NW)$/.test(value) ? value : null)
  const street = row.situs_street?.trim()
  const city = row.situs_community?.trim() || ''
  const suffix = row.situs_suffix?.trim()
  const known =
    /^(AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PKWY|PL|RD|SQ|ST|TER|TRL|WAY|PLZ|PT|VW|WALK|PATH|ROW|CV|RUN|VIS|GLN)$/
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: /^[A-Z '\-]+$/.test(city) ? city : null,
    street_number: row.situs_address > 0 ? String(row.situs_address) : null,
    street_name: street && !/\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(street) ? street : null,
    street_pre_directional_text: direction(row.situs_pre_dir),
    street_post_directional_text: direction(row.situs_post_dir),
    street_suffix_type: known.test(suffix) ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: row.situs_suite?.trim() || null,
    route_number: null,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('parcel'))
  const row = data.features?.[0]?.attributes
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const where = request('parcel').multiValueQueryString.where[0]
  if (
    !/^\d{10}$/.test(row?.apn) ||
    data.features.length !== 1 ||
    data.exceededTransferLimit ||
    where !== `apn='${row.apn}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    throw Error('Ambiguous or mismatched APN')

  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const stem = 'source_http_request_' + name
    await writeJson(stem, request(name))
    await link('source_http_request_has_source_document', stem, input.capture_documents[name])
    return stem
  }
  const parcelSource = await source('parcel')
  await writeJson('normalized_address', address(row))
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)

  // Assessor's Property Assessment Record, via SanGIS. An observed physical
  // improvement has no implied permit, contractor, or construction date.
  // https://geo.sandag.org/server/rest/directories/downloads/Parcels.pdf
  const addition = Number.isInteger(row.addition_area) && row.addition_area > 0
  if (!addition && row.pool !== 'Y') throw Error('No recorded addition or pool')
  await writeJson('parcel', { parcel_identifier: row.apn })
  await link('parcel_has_source_http_request', 'parcel', parcelSource)

  await writeJson('property', parcelProperty(row))
  await link('property_has_source_http_request', 'property', parcelSource)
  async function improvement(name, type) {
    await writeJson(name, {
      improvement_type: type,
      ...(type === 'BuildingAddition' && { improvement_action: 'Addition' }),
      improvement_status: 'Completed',
      contractor_type: null,
      completion_date: null,
    })
    await link('property_has_property_improvement', 'property', name)
    await link('property_improvement_has_source_http_request', name, parcelSource)
  }
  if (addition) {
    await improvement('property_improvement', 'BuildingAddition')
    // ADDITION_AREA is the part added to total living area.
    await writeJson(
      'layout',
      layout('Living Area', 1, {
        size_square_feet: row.addition_area,
        livable_area_sq_ft: row.addition_area,
      }),
    )
    await link('property_improvement_has_layout', 'property_improvement', 'layout')
    await link('layout_has_source_http_request', 'layout', parcelSource)
  }
  if (row.pool === 'Y')
    await improvement(
      addition ? 'property_improvement_pool' : 'property_improvement',
      'PoolSpaInstallation',
    )
  // Only these two relationships are singletons.
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
}
