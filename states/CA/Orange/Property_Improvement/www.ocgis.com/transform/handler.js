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

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const row = feature?.attributes
  const id = row?.ASSESSMENT_NO
  if (
    !/^\d{3}-\d{3}-\d{2}$/.test(id) ||
    data.exceededTransferLimit ||
    data.features.length !== 1 ||
    request('parcel').multiValueQueryString.where[0] !== "ASSESSMENT_NO='" + id + "'"
  )
    throw Error('Ambiguous or mismatched APN')
  const apn = id.replace(/-/g, '')
  for (const raw of [
    input.parcel?.parcel_identifier,
    input.property?.parcel_identifier,
    input.parcel_id,
  ]) {
    if (raw != null && raw !== id && raw !== apn) throw Error('Seed APN mismatch')
  }
  const { x, y } = feature.centroid
  const points = JSON.parse(await readCapture('situs'))
  const matches = points.features.filter(
    ({ attributes: a }) =>
      [a.Address?.trim(), a.City?.trim()].join(' ') === row.SITE_ADDRESS.trim(),
  )
  const site = matches[0]?.attributes
  if (
    points.exceededTransferLimit ||
    matches.length !== 1 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    request('situs').multiValueQueryString.geometry[0] !== x + ',' + y ||
    site.StateAbbr !== 'CA' ||
    !/^\d{5}$/.test(site.ZipCode) ||
    site.Unit?.trim() ||
    site.Address.trim() !== site.AddressNumber + ' ' + site.StreetName.trim()
  )
    throw Error('Missing, multi-unit or conflicting address point')
  const parts = site.StreetName.trim().split(/\s+/)
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 2 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row'
      .split(' ')
      .find((v) => v.toUpperCase() === parts[parts.length - 1])
  if (suffix) parts.pop()
  if (!parts.length || parts.some((s) => direction.test(s))) throw Error('Ambiguous street')
  const address = {
    country_code: 'US',
    state_code: 'CA',
    county_name: 'Orange',
    city_name: site.City.trim(),
    street_number: String(site.AddressNumber),
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    postal_code: site.ZipCode,
    plus_four_postal_code: null,
    unit_identifier: null,
    route_number: null,
  }
  for (const seed of [input.address, input.normalized_address]) {
    if (!seed) continue
    for (const [k, v] of Object.entries(address))
      if (seed[k] != null && String(seed[k]).trim().toUpperCase() !== String(v ?? '').toUpperCase())
        throw Error('Seed address mismatch: ' + k)
  }
  const gis = await source('parcel')
  const point = await source('situs')
  await writeJson('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', gis)
  await link('normalized_address_has_source_http_request', 'normalized_address', point)

  const year =
    /^(18|19|20)\d\d$/.test(row.YEAR_BUILT) && Number(row.YEAR_BUILT) <= new Date().getUTCFullYear()
      ? Number(row.YEAR_BUILT)
      : null
  await writeJson('property', {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: 'LandParcel',
    ...(year && { build_status: 'Improved', property_structure_built_year: year }),
  })
  await link('property_has_source_http_request', 'property', gis)

  // YEAR_BUILT establishes an existing structure. No permit, exact completion
  // date, inspection, use classification, or construction cost is implied.
  if (!year) throw Error('No assessor construction year')
  await writeJson('parcel', { parcel_identifier: id })
  await link('parcel_has_source_http_request', 'parcel', gis)
  await writeJson('property_improvement', {
    improvement_type: 'GeneralBuilding',
    improvement_status: 'Completed',
    contractor_type: null,
    completion_date: null,
  })
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_source_http_request', 'property_improvement', gis)
  await writeJson('layout', layout('Building', 1, { built_year: year }))
  await link('property_improvement_has_layout', 'property_improvement', 'layout')
  await link('layout_has_source_http_request', 'layout', gis)
}
