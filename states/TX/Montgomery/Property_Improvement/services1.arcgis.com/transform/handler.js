function clean(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
}
function address(line, mail = false) {
  if (!clean(line)) throw Error('No situs available')
  const m =
    /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+?) ([A-Z]+)(?: ([NS][EW]?|[EW]))?(?: ((?:APT|UNIT|STE|PMB|#) ?[A-Z0-9-]+))?, ([A-Z '-]+) ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
      clean(line),
    )
  const suffixes =
    'Ave Blvd Bnd Br Cir Ct Cv Dr Fwy Grn Hwy Ln Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing'.split(
      ' ',
    )
  const suffix = suffixes.find((x) => x.toUpperCase() === m?.[4])
  if (!m || !suffix || /\b(?:APT|UNIT|STE|PMB|[NS][EW]?|[EW])\b/.test(m[3]) || (!mail && m[8] !== 'TX'))
    throw Error('Ambiguous address')
  return {
    country_code: 'US',
    ...(!mail && { county_name: 'Montgomery' }),
    state_code: m[8],
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[9],
    plus_four_postal_code: m[10] || null,
    route_number: null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const requests = Object.create(null)
  const refs = Object.create(null)
  let sequence = 0
  const link = (type, from, to) =>
    writeRelationship({ name: 'relationship_' + ++sequence, type, from, to })
  for (const entry of captures) {
    const { name, request } = entry
    if (requests[name]) throw Error('Duplicate capture')
    requests[name] = request
    const ref = 'source_http_request_' + sequence
    await writeJson(ref, request)
    const doc = input.capture_documents?.[name]
    if (!doc) throw Error('Use --embed-captures')
    await link('source_http_request_has_source_document', ref, doc)
    refs[name] = ref
  }
  const source = (type, key, cap) => link(type + '_has_source_http_request', key, refs[cap])
  async function emit(type, key, record, ...sources) {
    await writeJson(key, record)
    for (const cap of sources) await source(type, key, cap)
  }
  const layer = JSON.parse(await readCapture('gis'))
  const f = layer.features?.[0]?.attributes
  const id = String(f?.pid)
  if (
    layer.features?.length !== 1 ||
    layer.exceededTransferLimit ||
    !/^\d+$/.test(id) ||
    String(f.PIN) !== id ||
    requests.gis.multiValueQueryString.where[0] !== 'pid=' + id ||
    requests.gis.url !==
      'https://services1.arcgis.com/PRoAPGnMSUqvTrzq/arcgis/rest/services/Tax_Parcel_view/FeatureServer/0/query'
  )
    throw Error('Invalid or mismatched GIS parcel')
  const situs = address(f.situs)
  const residential = f.stateCd === 'A1'
  const built =
    Number.isInteger(f.imprvActualYearBuilt) &&
    f.imprvActualYearBuilt >= 1700 &&
    f.imprvActualYearBuilt <= Number(f.pYear)
  const property = {
    parcel_identifier: id,
    property_type: residential ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: f.legalDescription || null,
  }
  if (residential) property.property_usage_type = 'Residential'
  if (built) {
    property.property_structure_built_year = f.imprvActualYearBuilt
    property.build_status = 'Improved'
  }
  const subdivision = f.legalDescription?.match(/^(?:S\d+ - )?([^,]+),\s*(?:BLOCK|LOT)\b/i)
  if (subdivision) property.subdivision = subdivision[1]
  await emit('property', 'property', property, 'gis')
  await emit('normalized_address', 'normalized_address', situs, 'gis')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'gis')
  // MCAD main improvement area is not a breakdown of heated or conditioned space.
  // A1 denotes single family residential. Treat a built, assessed main dwelling
  // as a finished interior building for the required layout flags, not a room count.
  if (residential && built && f.imprvMainArea > 0) {
    const layout = {
      flooring_material_type: null,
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
      space_type: 'Building',
      space_type_index: '1',
      is_exterior: false,
      is_finished: true,
      built_year: f.imprvActualYearBuilt,
      size_square_feet: f.imprvMainArea,
    }
    await emit('layout', 'layout', layout, 'gis')
    // Appraisal inventory, with no permit, contractor, fee or completion day implied.
    await emit(
      'property_improvement',
      'property_improvement',
      {
        improvement_type: 'ResidentialConstruction',
        improvement_status: 'Completed',
        contractor_type: null,
        completion_date: null,
      },
      'gis',
    )
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await link('property_has_property_improvement', 'property', 'property_improvement')
    await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
    await link('property_improvement_has_layout', 'property_improvement', 'layout')
  } else throw Error('Expected an A1 building with year and main area')
}
