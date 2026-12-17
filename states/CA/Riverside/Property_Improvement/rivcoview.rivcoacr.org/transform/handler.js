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

  // A single existing dwelling on the roll is evidence of residential
  // construction. Year Built is distinct from Effective Year Built.
  const buildings = row.imprv
  if (!Array.isArray(buildings) || buildings.length !== 1 || !Array.isArray(buildings[0].details))
    throw Error('Expected one assessed building')
  const detail = (label) => {
    const matches = buildings[0].details.filter((item) => item.label === label)
    return matches.length === 1 ? matches[0].value : null
  }
  const built = detail('Year Built')
  const type = detail('Building Type')
  const manufactured = /Manufactured Home/i.test(type)
  if (!/^\d{4}$/.test(built) || !(manufactured || /Single Family Residence/i.test(type)))
    throw Error('Expected an assessed dwelling with a construction year')

  await writeJson('parcel', { parcel_identifier: id })
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request')
  await writeJson('property', {
    parcel_identifier: id,
    property_type: manufactured ? 'ManufacturedHome' : 'Building',
    property_legal_description_text: row.LegalDescription?.trim() || null,
    property_structure_built_year: Number(built),
  })
  await link('property_has_source_http_request', 'property', 'source_http_request')
  await writeJson('normalized_address', await situs(readCapture, id))
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request_situs',
  )
  // No permit, contractor, or exact completion date is inferred from a year.
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_status: 'Completed',
    completion_date: null,
    contractor_type: null,
  })
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link(
    'property_improvement_has_source_http_request',
    'property_improvement',
    'source_http_request',
  )
}
