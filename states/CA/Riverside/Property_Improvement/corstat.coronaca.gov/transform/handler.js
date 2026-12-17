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

function improvementType(permit) {
  const type = [permit.permittype, permit.permitsubtype].join(' ').toUpperCase()
  if (/SOLAR|PHOTOVOLTAIC/.test(type)) return 'Solar'
  if (/ROOF/.test(type)) return 'Roofing'
  if (/PLUMB/.test(type)) return 'Plumbing'
  if (/MECHANICAL|HVAC/.test(type)) return 'MechanicalHVAC'
  if (/ELECTRICAL/.test(type)) return 'Electrical'
  if (/DEMOLITION/.test(type)) return 'Demolition'
  if (/FIRE SPRINKLER/.test(type)) return 'FireProtectionSystem'
  if (/POOL|\bSPA\b/.test(type)) return 'PoolSpaInstallation'
  if (/COMMERCIAL/.test(type)) return 'CommercialConstruction'
  if (/RESIDENTIAL/.test(type)) return 'ResidentialConstruction'
  if (/BUILDING/.test(type)) return 'GeneralBuilding'
  return null
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const rows = JSON.parse(await readCapture('permit'))
  const permit = rows[0]
  if (rows.length !== 1 || !permit.permit_no || !permit.issued || !/^\d{9}$/.test(permit.site_apn))
    throw Error('Expected a single issued permit with an APN')
  const id = permit.site_apn
  const request = input.captures.captures.find((entry) => entry.name === 'permit').request
  if (!request.multiValueQueryString?.$where?.[0].startsWith("site_apn='" + id + "'"))
    throw Error('Permit does not match requested parcel')
  await writeJson('source_http_request', request)
  await writeJson('parcel', { parcel_identifier: id })
  await writeJson('normalized_address', await situs(readCapture, id))
  const statuses = {
    ISSUED: 'Permitted',
    FINALED: 'Completed',
    COMPLETED: 'Completed',
    'IN PROGRESS': 'InProgress',
    'ON HOLD': 'OnHold',
    CANCELLED: 'Cancelled',
    CANCELED: 'Cancelled',
    WITHDRAWN: 'Cancelled',
  }
  await writeJson('property_improvement', {
    permit_number: permit.permit_no,
    application_received_date: permit.applied?.slice(0, 10) ?? null,
    permit_issue_date: permit.issued.slice(0, 10),
    improvement_status: statuses[permit.status] ?? null,
    improvement_type: improvementType(permit),
    completion_date: null,
    contractor_type: null,
  })
  const link = (type, from, to) => writeRelationship({ type, name: from + '_has_' + to, from, to })
  const site = input.captures.captures.find((entry) => entry.name === 'situs')
  await writeJson('source_http_request_situs', site.request)
  if (input.capture_documents) {
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents['permit'],
    )
    await link(
      'source_http_request_has_source_document',
      'source_http_request_situs',
      input.capture_documents.situs,
    )
  }

  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request_situs',
  )
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link(
    'property_improvement_has_source_http_request',
    'property_improvement',
    'source_http_request',
  )
}
