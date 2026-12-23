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
  const typeCode = suffixes.find((s) => s.toUpperCase() === type)
  const dir = text(direction)?.toUpperCase() ?? null
  const missing =
    /^(?:UNKNOWN|UNASSIGNED|NONE|NULL|N\/?A|NOT AVAILABLE|VACANT|NO ADDRESS|UNNAMED|TBD|PRIVATE|ADDRESS NOT ASSIGNED)$|PROTECTED|GOV\.? CODE/
  if (
    !/^[1-9]\d*[A-Z]?$/.test(text(number) ?? '') ||
    !street ||
    !/[A-Z0-9]/.test(street) ||
    missing.test(street) ||
    /#|\b(?:APT|UNIT|SUITE|STE|E|N|NE|NW|S|SE|SW|W)\b/.test(street) ||
    (dir && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(dir)) ||
    (type && !typeCode) ||
    !town ||
    !/^[A-Z][A-Z '-]*$/.test(town) ||
    missing.test(town) ||
    !postal ||
    !/^9[0-6]\d{3}$/.test(postal[1])
  )
    return null
  return {
    street_number: text(number),
    street_pre_directional_text: dir,
    street_name: street,
    street_suffix_type: typeCode ?? null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: town,
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal[1],
    plus_four_postal_code: postal?.[2] ?? null,
  }
}

const parcels =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query'

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const captures = input.captures?.captures
  const capture = captures?.[0]
  const selector = input.captures?.request_identifier
  if (captures?.length !== 1 || capture?.name !== 'parcel' || !capture.request)
    return reject('INVALID_PARCEL_CAPTURE')
  const raw = await readCapture('parcel')
  let data
  try {
    data = JSON.parse(raw)
  } catch (error) {
    if (error instanceof SyntaxError) return reject('INVALID_PARCEL_JSON')
    throw error
  }
  const request = capture.request
  const p = data?.features?.[0]?.attributes
  const apn = p?.APN
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1 ||
    typeof apn !== 'string' ||
    !/^\d{9}$/.test(apn)
  )
    return reject('INVALID_PARCEL_RESULTS')
  const query = request.multiValueQueryString
  const matches = (key, value) =>
    Array.isArray(query?.[key]) && query[key].length === 1 && query[key][0] === value
  // Verify the exact page selector and assembled APN. The offline split has
  // already checked ordering and uniqueness across the entire county export.
  const where = query?.where?.[0]
  const oid = p.OBJECTID
  const lower = typeof where === 'string' && /^OBJECTID > ([1-9]\d*)$/.exec(where)
  const subset = typeof where === 'string' && /^APN IN \('\d{9}'(?:,'\d{9}'){0,99}\)$/.test(where)
  if (
    request.method !== 'GET' ||
    request.url !== parcels ||
    Object.keys(query ?? {}).length !== 9 ||
    !matches('where', where) ||
    !(where === '1=1' || (lower && oid > Number(lower[1])) || (subset && where.includes("'" + apn + "'"))) ||
    !Number.isSafeInteger(oid) || oid < 1 ||
    !matches('outFields', '*') ||
    !matches('orderByFields', 'OBJECTID ASC') ||
    !matches('resultType', 'standard') ||
    !matches('resultRecordCount', '10000') ||
    !matches('returnGeometry', 'false') ||
    !matches('returnCentroid', 'true') ||
    !matches('outSR', '4326') ||
    !matches('f', 'json') ||
    data.spatialReference?.wkid !== 4326 ||
    selector !== apn ||
    input.parcel?.parcel_identifier !== apn
  )
    return reject('PARCEL_CAPTURE_MISMATCH')
  const situs = address(
    p.SITUS_NBR,
    p.SITUS_PREDIR,
    p.SITUS_NAME,
    p.SITUS_TYPE,
    p.SITUS_CITY,
    p.SITUS_ZIP,
  )
  if (!situs) return reject('MISSING_OR_AMBIGUOUS_SITUS')
  // The component fields have no separate unit. Reject extra text in the full situs.
  const full = [
    situs.street_number,
    situs.street_pre_directional_text,
    situs.street_name,
    situs.street_suffix_type,
    situs.city_name,
    'CA',
    text(p.SITUS_ZIP),
  ]
    .filter(Boolean)
    .join(' ')
    .toUpperCase()
  if (
    text(p.SITUS_ADDRESS)?.toUpperCase().replace(/\s+/g, ' ') !== full ||
    text(p.SITUS_UNIT) ||
    text(p.SITUS_APT) ||
    text(p.SITUS_POSTDIR)
  )
    return reject('CONFLICTING_SITUS')
  const centroid = data.features[0].centroid
  if (
    !(
      Number.isFinite(centroid?.x) &&
      Number.isFinite(centroid?.y) &&
      centroid.x >= -180 &&
      centroid.x < 0 &&
      centroid.y > 0 &&
      centroid.y <= 90
    )
  )
    return reject('INVALID_PARCEL_CENTROID')
  const parcelSource = 'source_http_request_parcel'
  await writeJson(parcelSource, capture.request)
  await link('source_http_request_has_source_document', parcelSource, input.capture_documents.parcel)
  await writeJson('parcel', { parcel_identifier: apn })
  await writeJson('normalized_address', situs)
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
    ...(residential && { property_usage_type: 'Residential' }),
    ...(residential && building > 0 && { build_status: 'Improved' }),
    property_legal_description_text: null,
  })
  await link('property_has_source_http_request', 'property', parcelSource)
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_parcel', 'property', 'parcel')
  await writeJson('location', {
    township: null,
    range: null,
    section: null,
    block: null,
    latitude: centroid?.y ?? null,
    longitude: centroid?.x ?? null,
  })
  await link('property_has_location', 'property', 'location')
  await link('location_has_source_http_request', 'location', parcelSource)

  await writeJson('geometry', { latitude: centroid.y, longitude: centroid.x })
  await link('parcel_has_geometry', 'parcel', 'geometry')
  await link('geometry_has_source_http_request', 'geometry', parcelSource)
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
