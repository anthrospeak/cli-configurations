async function situs(readCapture, id, request, reportedStreet) {
  const filter = request?.multiValueQueryString?.where
  if (
    request?.method !== 'GET' ||
    request.url !==
      'https://gis.conserveriverside.com/arcgis/rest/services/PublicServices/Parcel_Info_Public/FeatureServer/0/query' ||
    filter?.length !== 1 ||
    filter[0] !== "apn='" + id + "'"
  )
    throw Error('Situs request does not identify this parcel')
  const { features, exceededTransferLimit } = JSON.parse(await readCapture('situs'))
  if (exceededTransferLimit || features?.length !== 1 || features[0].attributes.apn !== id)
    throw Error('Mismatched situs parcel')
  const a = features[0].attributes
  const clean = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase() || null
  const direction = (value) =>
    /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(clean(value)) ? clean(value) : null
  const zip = clean(a.zip_code)?.match(/^(\d{5})(?:-?(\d{4}))?$/)
  // Riverside County Road Standards, street name signs, use TR for Trail.
  const suffix = clean(a.street_type) === 'TR' ? 'TRL' : clean(a.street_type)
  const types =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row'.split(
      ' ',
    )
  const city = clean(a.city)
  const number = clean(a.street_number)
  const street = clean(a.street_name)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number ?? '') ||
    !street ||
    /^(UNKNOWN|UNASSIGNED|NONE|N\/A|TBD|0)$/.test(street)
  )
    throw Error('Missing property street in parcel situs')
  const line = [
    number,
    a.street_predirection,
    street,
    a.street_type,
    a.street_suffix,
    a.unit_number,
  ]
    .filter(Boolean)
    .join(' ')
  const normalize = (value) =>
    clean(value)
      ?.replace(/[.#,]/g, ' ')
      .replace(/\b(?:UNIT|APT|SUITE)\s+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  if (clean(reportedStreet) && normalize(reportedStreet) !== normalize(line))
    throw Error('Source street or unit conflicts with parcel situs')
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
  const condition = request.multiValueQueryString.$where[0]
  if (
    condition !== "site_apn='" + id + "' AND issued IS NOT NULL" &&
    condition !==
      "site_apn='" + id + "' AND issued IS NOT NULL AND permit_no='" + permit.permit_no + "'"
  )
    throw Error('Permit number differs from request')
  await writeJson('source_http_request', request)
  await writeJson('parcel', { parcel_identifier: id })
  const site = input.captures.captures.find((entry) => entry.name === 'situs')
  const address = await situs(readCapture, id, site.request, permit.site_addr)
  if (
    (permit.site_state && permit.site_state !== address.state_code) ||
    (permit.site_city &&
      address.city_name &&
      permit.site_city.toUpperCase() !== address.city_name) ||
    (permit.site_zip && address.postal_code && permit.site_zip.slice(0, 5) !== address.postal_code)
  )
    throw Error('Permit locality conflicts with parcel situs')
  await writeJson('normalized_address', address)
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
