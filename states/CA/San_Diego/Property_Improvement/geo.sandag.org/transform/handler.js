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
  const clean = (v) => v?.trim() || ''
  const street = clean(row.situs_street),
    city = clean(row.situs_community),
    unit = clean(row.situs_suite)
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(clean(row.situs_zip))
  const dir = (v) => {
    if (!clean(v)) return null
    if (!/^(N|NE|E|SE|S|SW|W|NW)$/.test(clean(v))) throw Error('Unsupported situs direction')
    return clean(v)
  }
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
    throw Error('Missing or ambiguous parcel situs')
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: city,
    street_number: String(row.situs_address),
    street_name: street,
    street_pre_directional_text: dir(row.situs_pre_dir),
    street_post_directional_text: dir(row.situs_post_dir),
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

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('parcel'))
  const row = data.features?.[0]?.attributes
  const request = (name) => requestFor(input, name)
  const query = request('parcel')
  if (
    query.url !==
      'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query' ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    typeof row?.apn !== 'string' ||
    row.apn_8 !== row.apn.slice(0, 8)
  )
    throw Error('Invalid parcel source')
  const where = query.multiValueQueryString.where.join()
  if (
    !/^\d{10}$/.test(row?.apn) ||
    data.features.length !== 1 ||
    where !== `apn='${row.apn}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    throw Error('Ambiguous or mismatched APN')

  const siteAddress = address(row)
  // Assessor's Property Assessment Record, via SanGIS. An observed physical
  // improvement has no implied permit, contractor, or construction date.
  // https://geo.sandag.org/server/rest/directories/downloads/Parcels.pdf
  const addition =
    Number.isInteger(row.addition_area) &&
    row.addition_area > 0 &&
    row.addition_area < 99999 &&
    row.addition_area <= row.total_lvg_area
  if (!addition && row.pool !== 'Y') throw Error('No recorded addition or pool')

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

  await writeJson('parcel', { parcel_identifier: row.apn })
  await link('parcel_has_source_http_request', 'parcel', parcelSource)

  await writeJson('property', parcelProperty(row))
  await link('property_has_source_http_request', 'property', parcelSource)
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
  if (addition) {
    await improvement('property_improvement', 'BuildingAddition')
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
