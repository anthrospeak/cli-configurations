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
    throw Error('Missing geographic centroid')
  const rows = JSON.parse(await readCapture('assessment'))
  const assessment = rows[0]
  const roll = request('assessment')
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    assessment.Parcel_number !== row.apn ||
    roll.url !== 'https://www.sdarcc.gov/bin/cosd/parcel-request' ||
    roll.multiValueQueryString.parcelNumber?.join() !== row.apn ||
    !/^(19|20)\d{2}$/.test(assessment.Assessment_year) ||
    Number(assessment.Assessment_year) > new Date().getUTCFullYear() + 1 ||
    !Number.isFinite(assessment.Total_assessed_value) ||
    [
      'Land_Value',
      'Improvements_Value',
      'Total_assessed_value',
      'Total_exemptions_value',
      'Net_taxable_value',
    ].some((k) => assessment[k] != null && (!Number.isFinite(assessment[k]) || assessment[k] < 0))
  )
    throw Error('Mismatched or incomplete assessment')
  const equal = (a, b) => String(a ?? '').trim() === String(b ?? '').trim()
  if (
    !equal(assessment.Situs_state, 'CA') ||
    !equal(assessment.Situs_st_nbr, row.situs_address) ||
    !equal(assessment.Situs_st_name, row.situs_street) ||
    !equal(assessment.Situs_st_type, row.situs_suffix) ||
    !equal(assessment.Situs_unit_nbr, row.situs_suite) ||
    !equal(assessment.Situs_fraction, row.situs_fraction) ||
    !equal(assessment.Situs_prfx_dir, row.situs_pre_dir) ||
    !equal(assessment.Situs_sffx_dir, row.situs_post_dir) ||
    !equal(assessment.Situs_Community, row.situs_community) ||
    !equal(assessment.Situs_zip?.trim().slice(0, 5), row.situs_zip?.slice(0, 5))
  )
    throw Error('Assessment and parcel situs disagree')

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

  // The secured assessment roll does not state the tax due.
  const rollSource = await source('assessment')
  await writeJson('file', {
    name: assessment.Assessment_year + ' San Diego secured assessment roll entry',
    original_url: request('assessment').url + '?parcelNumber=' + row.apn,
  })
  await writeJson('tax', {
    tax_year: Number(assessment.Assessment_year),
    property_land_amount: assessment.Land_Value ?? null,
    property_building_amount: assessment.Improvements_Value ?? null,
    property_assessed_value_amount: assessment.Total_assessed_value,
    property_exemption_amount: assessment.Total_exemptions_value ?? null,
    ...(Number.isFinite(assessment.Net_taxable_value) && {
      property_taxable_value_amount: assessment.Net_taxable_value,
    }),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  // The secured roll gives a combined exemption total only. Its
  // Proposition 13 text describes an assessment cap, not an exemption type.
  if (Number.isFinite(assessment.Total_exemptions_value) && assessment.Total_exemptions_value > 0) {
    await writeJson('tax_exemption', {
      tax_year: Number(assessment.Assessment_year),
      exemption_value: assessment.Total_exemptions_value,
    })
    await link('tax_has_exemptions', 'tax', 'tax_exemption')
    await link('tax_exemption_has_source_http_request', 'tax_exemption', rollSource)
  }
  await writeJson('tax_authority', {
    authority_name: 'County of San Diego',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('tax_has_authority', 'tax', 'tax_authority')
  await link('property_has_tax_authority', 'property', 'tax_authority')
  await link('tax_authority_has_source_http_request', 'tax_authority', rollSource)
  await link('property_has_tax', 'property', 'tax')
  await link('property_has_file', 'property', 'file')
  await link('tax_has_file', 'tax', 'file')
  await link('file_has_source_http_request', 'file', rollSource)
  await link('tax_has_source_http_request', 'tax', rollSource)
}
