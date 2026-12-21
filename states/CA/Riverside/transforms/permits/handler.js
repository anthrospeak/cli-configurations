function clean(value) {
  return String(value ?? '').trim() || null
}

function parseAddress(line, city, postal, unit) {
  if (typeof line !== 'string') return null
  const town = clean(city)?.toUpperCase()
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(postal))
  const invalid = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|NOT APPLICABLE|UNSPECIFIED|N A|NOT AVAILABLE|VACANT|PLACEHOLDER|DUMMY|INVALID)\b/
  let street = String(line ?? '').toUpperCase().trim().replace(/\./g, '').replace(/\s+/g, ' ')
  const secondary = /,?\s+(?:NO\s*#|#|(?:APT|UNIT|STE|SUITE|SPACE)\s+#?)\s*([A-Z0-9-]+)$/.exec(street)
  const separate = clean(unit)?.toUpperCase().replace(/^(?:APT |UNIT |STE |SUITE |SPACE |#)\s*/, '')
  if (secondary && separate && secondary[1] !== separate) return null
  const identifier = separate ?? secondary?.[1] ?? null
  if (secondary) street = street.slice(0, secondary.index)
  if ((town && (!/^[A-Z][A-Z '-]*$/.test(town) || invalid.test(town))) || (clean(postal) && !zip) ||
      !/^[1-9]\d*[A-Z]? [A-Z0-9 '-]+$/.test(street) || invalid.test(street) ||
      /\b(?:APT|UNIT|SUITE|STE|SPACE)\b/.test(street) ||
      (identifier != null && (/^0+$/.test(identifier) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(identifier) || invalid.test(identifier))))
    return null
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
    return null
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

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return false
  const day = value.slice(0, 10)
  const date = new Date(day + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const request = input.captures.captures.find((entry) => entry.name === 'permit')?.request
  const where = request?.multiValueQueryString?.$where
  if (request?.method !== 'GET' || request.url !== 'https://corstat.coronaca.gov/resource/2agx-camz.json' ||
      !Array.isArray(where) || where.length !== 1 || typeof where[0] !== 'string')
    throw Error('Expected a Corona permit request')
  const rows = JSON.parse(await readCapture('permit'))
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0]) return reject('INVALID_PERMIT_CAPTURE')
  const permit = rows[0]
  const id = permit.site_apn
  if (typeof id !== 'string' || !/^\d{9}$/.test(id)) return reject('INVALID_PARCEL_IDENTIFIER')
  if (typeof permit.permit_no !== 'string' || !/^[A-Za-z0-9-]+$/.test(permit.permit_no))
    return reject('INVALID_PERMIT_NUMBER')
  if (where[0] !== "site_apn='" + id + "' AND issued IS NOT NULL AND permit_no='" + permit.permit_no + "'")
    return reject('PERMIT_REQUEST_MISMATCH')
  if (permit.site_state && permit.site_state !== 'CA') return reject('INVALID_PERMIT_STATE')
  const address = parseAddress(permit.site_addr, permit.site_city, permit.site_zip)
  if (!address) return reject('INVALID_SITUS_ADDRESS')
  if (!validDate(permit.issued)) return reject('INVALID_ISSUE_DATE')
  if (permit.applied != null && !validDate(permit.applied)) return reject('INVALID_APPLICATION_DATE')

  await writeJson('source_http_request', request)
  await writeJson('parcel', { parcel_identifier: id })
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
