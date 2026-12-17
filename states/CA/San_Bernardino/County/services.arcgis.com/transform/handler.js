const text = (value) => String(value ?? '').trim() || null

function address(number, direction, name, suffix, city, zip) {
  const street = text(name)?.toUpperCase()
  const town = text(city)?.toUpperCase()
  const type = text(suffix)?.toUpperCase()
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(zip))
  const suffixes =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'.split(
      ' ',
    )
  return {
    street_number: text(number),
    street_pre_directional_text: /^(N|S|E|W|NE|NW|SE|SW)$/.test(text(direction))
      ? text(direction)
      : null,
    street_name: street && !/\b(E|N|NE|NW|S|SE|SW|W)\b/.test(street) ? street : null,
    street_suffix_type: suffixes.find((s) => s.toUpperCase() === type) ?? null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: town && /^[A-Z '-]+$/.test(town) ? town : null,
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    const request = input.captures.captures.find((c) => c.name === name).request
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  const data = JSON.parse(await readCapture('parcel'))
  const { attributes: p, centroid } = data.features[0]
  const apn = p.APN
  const request = input.captures.captures.find((c) => c.name === 'parcel').request
  if (
    data.features.length !== 1 ||
    !/^\d{9}$/.test(apn) ||
    request.multiValueQueryString.where[0] !== "APN='" + apn + "'"
  )
    throw Error('Parcel mismatch')
  const parcelSource = await source('parcel')
  await writeJson('parcel', { parcel_identifier: apn })
  await writeJson(
    'normalized_address',
    address(p.SITUS_NBR, p.SITUS_PREDIR, p.SITUS_NAME, p.SITUS_TYPE, p.SITUS_CITY, p.SITUS_ZIP),
  )
  await link('parcel_has_source_http_request', 'parcel', parcelSource)
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)
  // ArcGIS drops the leading zero from the assessor's 0510 (SFR) code.
  const residential = /^0?510$/.test(text(p.TYPEUSE))
  const amount = (value) => {
    const raw = text(value)
    return /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw) ? Number(raw.replace(/,/g, '')) : null
  }
  const land = amount(p.LAND_VALUE)
  const building = amount(p.IMPR_VALUE)
  const exemption = amount(p.EXEM_VALUE)
  await writeJson('property', {
    parcel_identifier: apn,
    property_type: 'LandParcel',
    ...(residential && { property_usage_type: 'Residential', number_of_units: 1 }),
    ...(residential && building > 0 && { build_status: 'Improved' }),
    property_legal_description_text: null,
  })
  await writeJson('location', {
    township: null,
    range: null,
    section: null,
    block: null,
    latitude: centroid?.y ?? null,
    longitude: centroid?.x ?? null,
  })
  await link('property_has_source_http_request', 'property', parcelSource)
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await link('property_has_parcel', 'property', 'parcel')
  await link('location_has_source_http_request', 'location', parcelSource)
  if (Number.isFinite(centroid?.x) && Number.isFinite(centroid?.y)) {
    await writeJson('geometry', { latitude: centroid.y, longitude: centroid.x })
    await link('parcel_has_geometry', 'parcel', 'geometry')
    await link('geometry_has_source_http_request', 'geometry', parcelSource)
  }
  // This layer is an undated assessment snapshot. BASE_YEAR is a valuation
  // base, not a roll year. Only sum components for real-property-only rows.
  if (land != null && building != null && amount(p.PERS_VALUE) === 0) {
    const total = land + building
    await writeJson('tax', {
      tax_year: null,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
      property_land_amount: land,
      property_building_amount: building,
      property_assessed_value_amount: total,
      property_exemption_amount: exemption,
      ...(exemption != null &&
        exemption <= total && { property_taxable_value_amount: total - exemption }),
    })
    await link('property_has_tax', 'property', 'tax')
    await link('tax_has_source_http_request', 'tax', parcelSource)
  }
  if (Number(p.ACREAGE) > 0) {
    const acres = Number(p.ACREAGE)
    await writeJson('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560) || null,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
}
