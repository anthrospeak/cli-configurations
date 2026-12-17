async function situs(readCapture, id) {
  const { features } = JSON.parse(await readCapture('situs'))
  if (features?.length !== 1 || features[0].attributes.apn !== id) throw Error('Mismatched situs parcel')
  const a = features[0].attributes
  const clean = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase() || null
  const direction = (value) => (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(clean(value)) ? clean(value) : null)
  const zip = clean(a.zip_code)?.match(/^(\d{5})(?:-?(\d{4}))?$/)
  const suffix = clean(a.street_type)
  const types =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row'.split(
      ' ',
    )
  const city = clean(a.city)
  return {
    street_number: clean(a.street_number),
    street_pre_directional_text: direction(a.street_predirection),
    street_name: clean(a.street_name),
    street_suffix_type: types.find((type) => type.toUpperCase() === suffix) ?? null,
    street_post_directional_text: direction(a.street_suffix),
    unit_identifier: clean(a.unit_number),
    route_number: null,
    city_name: city && /^[A-Z '-]+$/.test(city) ? city : null,
    county_name: 'Riverside',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const rows = JSON.parse(await readCapture('assessment'))
  const request = input.captures.captures.find((entry) => entry.name === 'assessment')?.request
  const id = rows[0]?.Account
  if (rows.length !== 1 || !/^\d{9}$/.test(id) || !request?.body?.endsWith('&value=' + id))
    throw Error('Assessment and requested Riverside APN do not match')

  const row = rows[0]
  const link = (type, from, to) => writeRelationship({ type, name: from + '_has_' + to, from, to })
  await writeJson('source_http_request', request)
  const site = input.captures.captures.find((entry) => entry.name === 'situs')
  await writeJson('source_http_request_situs', site.request)
  if (input.capture_documents) {
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents['assessment'],
    )
    await link(
      'source_http_request_has_source_document',
      'source_http_request_situs',
      input.capture_documents.situs,
    )
  }

  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: row.LegalDescription?.trim() || null,
  })
  await link('property_has_source_http_request', 'property', 'source_http_request')

  await writeJson('normalized_address', await situs(readCapture, id))
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request_situs',
  )
  await link('property_has_address', 'property', 'normalized_address')
  const lat = Number(row.lat)
  const lon = Number(row.lng)
  if (!(row.lat && row.lng && Math.abs(lat) <= 90 && Math.abs(lon) <= 180))
    throw Error('Assessment is missing required coordinates')
  await writeJson('location', {
    latitude: lat,
    longitude: lon,
    township: null,
    range: null,
    section: null,
    block: null,
  })
  await link('property_has_location', 'property', 'location')

  await writeJson('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')

  const acres = Number(row.acreage)
  if (Number.isFinite(acres) && acres > 0) {
    await writeJson('lot', {
      lot_size_acre: acres,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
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
  }
}
