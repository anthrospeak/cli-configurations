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
  await writeJson('property', parcelProperty(row))
  const center = data.features[0].centroid
  if (
    !Number.isFinite(center?.x) ||
    !Number.isFinite(center?.y) ||
    Math.abs(center.x) > 180 ||
    Math.abs(center.y) > 90
  )
    throw Error('Missing geographic centroid')
  await writeJson('location', {
    longitude: center.x,
    latitude: center.y,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: /^LOT\s+(\d+[A-Z]?)(?=\s|\*|\\|$)/i.exec(row.legldesc?.trim())?.[1] ?? null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await link('location_has_source_http_request', 'location', parcelSource)
  await link('property_has_source_http_request', 'property', parcelSource)
  await writeJson('parcel', { parcel_identifier: row.apn })
  await link('property_has_parcel', 'property', 'parcel')
  await link('parcel_has_source_http_request', 'parcel', parcelSource)
  // SHAPE__Area uses the layer's native State Plane US feet (EPSG 2230).
  // USABLE_SQ_FEET is level pad area. Avoid geometry fallback on stacked APNs.
  const acres = Number.isFinite(row.acreage) && row.acreage > 0 ? row.acreage : null
  const single =
    row.sub_type === 1 && row.multi === 'N' && row.apn.endsWith('00') && !/^7[67]/.test(row.apn)
  const area = acres ? acres * 43560 : single ? row.SHAPE__Area : null
  if (Number.isFinite(area) && Math.round(area) > 0) {
    await writeJson('lot', {
      lot_size_acre: acres ?? area / 43560,
      lot_area_sqft: Math.round(area),
      lot_type: area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
    await link('lot_has_source_http_request', 'lot', parcelSource)
  }

  const frame = { A: 'Steel Frame', C: 'Masonry', D: 'Wood Frame' }[row.qual_class_shape?.[0]]
  if (frame) {
    await writeJson('structure', {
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
      primary_framing_material: frame,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    })
    await link('property_has_structure', 'property', 'structure')
    await link('structure_has_source_http_request', 'structure', parcelSource)
  }
  async function space(name, type, index, fields) {
    await writeJson(name, layout(type, index, fields))
    await link('property_has_layout', 'property', name)
    await link('layout_has_source_http_request', name, parcelSource)
  }
  // PAR encodes bedrooms in units but baths in tenths (025 = 2.5).
  const count = (value) => (/^\d{3}$/.test(value) && value !== '999' ? Number(value) : 0)
  if (
    Number.isInteger(row.total_lvg_area) &&
    row.total_lvg_area > 0 &&
    row.total_lvg_area < 99999
  ) {
    await space('layout_building', 'Building', 1, { livable_area_sq_ft: row.total_lvg_area })
    if (frame) await link('layout_has_structure', 'layout_building', 'structure')
  }
  for (let i = 1; i <= count(row.bedrooms); i++) await space('layout_bedroom_' + i, 'Bedroom', i)
  const baths = count(row.baths)
  if (baths % 5 === 0) {
    for (let i = 1; i <= Math.floor(baths / 10); i++)
      await space('layout_bathroom_' + i, 'Full Bathroom', i)
    if (baths % 10 === 5) await space('layout_half_bath', 'Half Bathroom / Powder Room', 1)
  }
  // Stalls do not establish garage attachment or the number of garages.
  if (count(row.carport_stalls))
    await space('layout_carport', 'Carport', 1, { is_finished: false, is_exterior: true })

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

  if (Number.isInteger(row.addition_area) && row.addition_area > 0)
    await improvement('property_improvement_addition', 'BuildingAddition')
  if (row.pool === 'Y') await improvement('property_improvement_pool', 'PoolSpaInstallation')

  // Keep the assessor's grant deed reference verbatim, including leading
  // zeros. Only County has the sales_history_has_deed relationship.
  const doc = row.docnmbr?.trim()
  const date = /^(\d{2})(\d{2})(\d{2})$/.exec(row.docdate?.trim())
  if (row.doctype === '1' && /^\d{6}$/.test(doc) && Number(doc) > 0 && date) {
    const recorded = '20' + date[3] + '-' + date[1] + '-' + date[2]
    const stamp = Date.parse(recorded)
    if (
      Number.isFinite(stamp) &&
      new Date(stamp).toISOString().slice(0, 10) === recorded &&
      stamp <= Date.now()
    ) {
      await writeJson('file', {
        name: 'SanGIS assessor record for grant deed ' + doc + ' recorded ' + recorded,
        original_url:
          request('parcel').url +
          '?where=apn%3D%27' +
          row.apn +
          '%27&outFields=%2A&returnGeometry=false&returnCentroid=true&outSR=4326&f=json',
      })

      await link('property_has_file', 'property', 'file')
      await link('file_has_source_http_request', 'file', parcelSource)
      await writeJson('sales_history', { ownership_transfer_date: recorded })
      await writeJson('deed', { deed_type: 'Grant Deed', instrument_number: doc })
      await link('property_has_sales_history', 'property', 'sales_history')
      await link('deed_has_file', 'deed', 'file')
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_source_http_request', 'deed', parcelSource)
      await link('sales_history_has_source_http_request', 'sales_history', parcelSource)
    }
  }

  // The GIS snapshot has no roll year. Only the separate secured roll
  // supplies a dated assessment, exemptions and the net taxable value.
  if ([row.asr_land, row.asr_impr, row.asr_total].every(Number.isFinite)) {
    await writeJson('tax', {
      tax_year: null,
      property_land_amount: row.asr_land,
      property_building_amount: row.asr_impr,
      property_assessed_value_amount: row.asr_total,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
    await link('property_has_tax', 'property', 'tax')
    await link('tax_has_source_http_request', 'tax', parcelSource)
    const jurisdiction = {
      CB: 'Carlsbad',
      CN: 'County of San Diego',
      CO: 'Coronado',
      CV: 'Chula Vista',
      DM: 'Del Mar',
      EC: 'El Cajon',
      EN: 'Encinitas',
      ES: 'Escondido',
      IB: 'Imperial Beach',
      LG: 'Lemon Grove',
      LM: 'La Mesa',
      NC: 'National City',
      OC: 'Oceanside',
      PW: 'Poway',
      SD: 'City of San Diego',
      SM: 'San Marcos',
      SO: 'Solana Beach',
      ST: 'Santee',
      VS: 'Vista',
    }[row.situs_juris]
    if (typeof jurisdiction === 'string') {
      await writeJson('tax_jurisdiction', {
        jurisdiction_name: jurisdiction,
        jurisdiction_type: row.situs_juris === 'CN' ? 'County' : 'Municipal',
      })
      await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
      await link('tax_jurisdiction_has_source_http_request', 'tax_jurisdiction', parcelSource)
    }
  }
}
