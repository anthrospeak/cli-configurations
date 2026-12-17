function clean(value) {
  return String(value ?? '').trim() || null
}

function parseAddress(line, city, postal, unit) {
  const town = clean(city)?.toUpperCase()
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(postal))
  const invalid = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|NOT APPLICABLE|UNSPECIFIED|N A|NOT AVAILABLE|VACANT|PLACEHOLDER|DUMMY|INVALID)\b/
  let street = String(line ?? '').toUpperCase().trim().replace(/\./g, '').replace(/\s+/g, ' ')
  const secondary = /,?\s+(?:NO\s*#|#|(?:APT|UNIT|STE|SUITE|SPACE)\s+#?)\s*([A-Z0-9-]+)$/.exec(street)
  const separate = clean(unit)?.toUpperCase().replace(/^(?:APT |UNIT |STE |SUITE |SPACE |#)\s*/, '')
  if (secondary && separate && secondary[1] !== separate) throw Error('Conflicting unit identifiers')
  const identifier = separate ?? secondary?.[1] ?? null
  if (secondary) street = street.slice(0, secondary.index)
  if ((town && (!/^[A-Z][A-Z '-]*$/.test(town) || invalid.test(town))) || (clean(postal) && !zip) ||
      !/^[1-9]\d*[A-Z]? [A-Z0-9 '-]+$/.test(street) || invalid.test(street) ||
      /\b(?:APT|UNIT|SUITE|STE|SPACE)\b/.test(street) ||
      (identifier != null && (/^0+$/.test(identifier) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(identifier) || invalid.test(identifier))))
    throw Error('Invalid or incomplete Riverside situs')
  const tokens = street.split(' ')
  const number = tokens.shift()
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = tokens.length > 1 && direction.test(tokens.at(-1)) ? tokens.pop() : null
  const expanded = { STREET: 'St', AVENUE: 'Ave', ROAD: 'Rd', BOULEVARD: 'Blvd', DRIVE: 'Dr', PLACE: 'Pl',
    COURT: 'Ct', LANE: 'Ln', CIRCLE: 'Cir', HIGHWAY: 'Hwy', PARKWAY: 'Pkwy', TERRACE: 'Ter', TRAIL: 'Trl' }
  const suffixes = 'St Ave Rd Blvd Way Dr Pl Ct Ln Cir Hwy Pkwy Ter Loop Trl Sq Aly Expy Plz Mall Walk Path'.split(' ')
  const suffix = expanded[tokens.at(-1)] ?? suffixes.find(s => s.toUpperCase() === tokens.at(-1))
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (!/[A-Z]/.test(name) || tokens.some(s => direction.test(s)) || /\b(?:ST|AVE|RD|BLVD|WAY|DR|CT|LN) \d/.test(name))
    throw Error('Missing or ambiguous street name')
  return {
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix ?? null, route_number: null, unit_identifier: identifier,
    city_name: town ?? null, county_name: 'Riverside', state_code: 'CA', country_code: 'US',
    postal_code: zip?.[1] ?? null, plus_four_postal_code: zip?.[2] ?? null,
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
    condition !==
      "site_apn='" + id + "' AND issued IS NOT NULL AND permit_no='" + permit.permit_no + "'"
  )
    throw Error('Permit number differs from request')
  await writeJson('source_http_request', request)
  await writeJson('parcel', { parcel_identifier: id })
  if (permit.site_state && permit.site_state !== 'CA') throw Error('Unexpected permit state')
  const address = parseAddress(permit.site_addr, permit.site_city, permit.site_zip)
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
  if (input.capture_documents) {
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents['permit'],
    )
  }

  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request',
  )
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link(
    'property_improvement_has_source_http_request',
    'property_improvement',
    'source_http_request',
  )
}
