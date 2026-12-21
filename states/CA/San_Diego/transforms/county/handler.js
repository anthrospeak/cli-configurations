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
  if (Number.isInteger(row.total_lvg_area) && row.total_lvg_area > 0 && row.total_lvg_area < 99999)
    property.build_status = 'Improved'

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
  const fields = [
    'situs_street', 'situs_community', 'situs_suite', 'situs_zip',
    'situs_pre_dir', 'situs_post_dir', 'situs_suffix', 'situs_fraction', 'situs_building', 'nucleus_situs_thru_fractn',
  ]
  if (fields.some((key) => row[key] != null && typeof row[key] !== 'string'))
    return { reason: 'INVALID_SITUS_ADDRESS' }
  const clean = (v) => v?.trim() || ''
  const street = clean(row.situs_street),
    city = clean(row.situs_community),
    unit = clean(row.situs_suite)
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(clean(row.situs_zip))
  const pre = clean(row.situs_pre_dir) || null
  const post = clean(row.situs_post_dir) || null
  const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
  if ((pre && !direction.test(pre)) || (post && !direction.test(post)))
    return { reason: 'INVALID_SITUS_DIRECTION' }
  const suffix = clean(row.situs_suffix)
  const placeholder =
    /^(?:UNKNOWN|NONE|NULL|N\/?A|VACANT|NO (?:SITUS|ADDRESS)|UNASSIGNED|UNNAMED|TBD|0+)$/i
  if (
    !Number.isInteger(row.situs_address) ||
    row.situs_address <= 0 ||
    !street ||
    !/[A-Z]/i.test(street) ||
    placeholder.test(street) ||
    /\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(street) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    placeholder.test(city) ||
    !zip ||
    !/^9[12]/.test(zip[1]) ||
    clean(row.situs_fraction) ||
    clean(row.situs_building) ||
    clean(row.nucleus_situs_thru_fractn) ||
    (row.nucleus_situs_from_nbr && row.nucleus_situs_from_nbr !== row.situs_address) ||
    (row.nucleus_situs_thru_nbr && row.nucleus_situs_thru_nbr !== row.situs_address) ||
    (unit && placeholder.test(unit))
  )
    return { reason: 'INVALID_SITUS_ADDRESS' }
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: city,
    street_number: String(row.situs_address),
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    route_number: null,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  }
}

function requestFor(input, name) {
  const hits = input.captures.captures.filter((c) => c.name === name)
  if (hits.length !== 1 || hits[0].request.method !== 'GET' || !input.capture_documents[name])
    throw Error('Missing or ambiguous source ' + name)
  return hits[0].request
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const body = await readCapture('parcel')
  let data
  try {
    data = JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) return reject('INVALID_CAPTURE_JSON')
    throw error
  }
  const row = data?.features?.[0]?.attributes
  const request = (name) => requestFor(input, name)
  const query = request('parcel')
  if (
    query.url !==
      'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query' ||
    !data ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    typeof row?.apn !== 'string' ||
    row.apn_8 !== row.apn.slice(0, 8)
  )
    return reject('INVALID_PARCEL_CAPTURE')
  const where = query.multiValueQueryString.where.join()
  if (
    !/^\d{10}$/.test(row?.apn) ||
    data.features.length !== 1 ||
    where !== `apn='${row.apn}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    return reject('PARCEL_IDENTIFIER_MISMATCH')

  if ([row.legldesc, row.subname].some((v) => v != null && typeof v !== 'string'))
    return reject('INVALID_PROPERTY_DESCRIPTION')
  const siteAddress = address(row)
  if (siteAddress.reason) return reject(siteAddress.reason)
  const center = data.features[0].centroid
  if (
    !Number.isFinite(center?.x) ||
    !Number.isFinite(center?.y) ||
    data.spatialReference?.wkid !== 4326 ||
    query.multiValueQueryString.outSR?.join() !== '4326' ||
    center.x < -118 ||
    center.x > -116 ||
    center.y < 32 ||
    center.y > 34
  )
    return reject('INVALID_PARCEL_CENTROID')

  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const stem = 'source_http_request_' + name
    await writeJson(stem, request(name))
    await link('source_http_request_has_source_document', stem, input.capture_documents[name])
    return stem
  }
  const parcelSource = await source('parcel')
  await writeJson('normalized_address', siteAddress)
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)
  await writeJson('property', parcelProperty(row))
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
    data.geometryProperties?.units === 'esriFeet' &&
    row.sub_type === 1 &&
    row.multi === 'N' &&
    row.apn.endsWith('00') &&
    !/^7[67]/.test(row.apn)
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
  async function improvement(name, type) {
    await writeJson(name, {
      improvement_type: type,
      ...(type === 'BuildingAddition' && { improvement_action: 'Addition' }),
      improvement_status: null,
      contractor_type: null,
      completion_date: null,
    })
    await link('property_has_property_improvement', 'property', name)
    await link('property_improvement_has_source_http_request', name, parcelSource)
  }

  if (
    Number.isInteger(row.addition_area) &&
    row.addition_area > 0 &&
    row.addition_area < 99999 &&
    row.addition_area <= row.total_lvg_area
  )
    await improvement('property_improvement_addition', 'BuildingAddition')
  if (row.pool === 'Y') await improvement('property_improvement_pool', 'PoolSpaInstallation')

  // Keep the assessor's grant deed reference verbatim, including leading
  // zeros. Only County has the sales_history_has_deed relationship.
  const doc = typeof row.docnmbr === 'string' ? row.docnmbr.trim() : ''
  const date = /^(\d{2})(\d{2})(\d{2})$/.exec(typeof row.docdate === 'string' ? row.docdate.trim() : '')
  if (row.doctype === '1' && /^\d{6}$/.test(doc) && doc !== '000000' && date) {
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
  if ([row.asr_land, row.asr_impr, row.asr_total].every((v) => Number.isFinite(v) && v >= 0)) {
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
