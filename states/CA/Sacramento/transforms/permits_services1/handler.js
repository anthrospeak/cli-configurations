function clean(value) {
  return String(value ?? '').trim() || null
}

function parseAddress(line, city, postal, unit) {
  const town = clean(city)?.toUpperCase()
  const rawPostal = clean(postal)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(rawPostal ?? '')
  const invalid = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|NOT APPLICABLE|UNSPECIFIED|N A|NOT AVAILABLE|VACANT|PLACEHOLDER|DUMMY|INVALID)\b/
  let street = String(line ?? '').toUpperCase().trim().replace(/\./g, '').replace(/\s+/g, ' ')
  if (!street) return { ok: false, reason: 'MISSING_SITUS_ADDRESS' }
  const secondary = /,?\s+(?:NO\s*#|#|(?:APT|UNIT|STE|SUITE|SPACE)\s+#?)\s*([A-Z0-9-]+)$/.exec(street)
  const separate = clean(unit)?.toUpperCase().replace(/^(?:APT |UNIT |STE |SUITE |SPACE |#)\s*/, '')
  if (secondary && separate && secondary[1] !== separate) {
    return { ok: false, reason: 'CONFLICTING_UNIT_IDENTIFIERS' }
  }
  const identifier = separate ?? secondary?.[1] ?? null
  if (secondary) street = street.slice(0, secondary.index)
  for (const extraUnit of street.matchAll(/(?:^|[\s,])(?:NO\s*#|#|(?:APT|UNIT|STE|SUITE|SPACE)\s+#?)\s*([A-Z0-9-]+)(?=$|[\s,])/g)) {
    if (identifier != null && extraUnit[1] !== identifier) {
      return { ok: false, reason: 'CONFLICTING_UNIT_IDENTIFIERS' }
    }
  }
  if (town && (!/^[A-Z][A-Z '-]*$/.test(town) || invalid.test(town))) {
    return { ok: false, reason: 'INVALID_SITUS_ADDRESS' }
  }
  if (rawPostal && !zip) {
    return { ok: false, reason: 'INVALID_POSTAL_CODE' }
  }
  if (identifier != null && (/^0+$/.test(identifier) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(identifier) || invalid.test(identifier))) {
    return { ok: false, reason: 'INVALID_UNIT_IDENTIFIER' }
  }
  if (invalid.test(street)) {
    return { ok: false, reason: 'INVALID_SITUS_ADDRESS' }
  }
  if (!/^[1-9]\d*[A-Z]?(?: |$)/.test(street)) {
    return { ok: false, reason: 'NO_HOUSE_NUMBER' }
  }
  if (!/^[1-9]\d*[A-Z]? [A-Z0-9 '-]+$/.test(street) || /\b(?:APT|UNIT|SUITE|STE|SPACE)\b/.test(street)) {
    return { ok: false, reason: 'INVALID_SITUS_ADDRESS' }
  }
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
  const trailingNumber = !suffix && /(?:^| )\d+(?:-[A-Z0-9]+|[A-Z])?$/.test(name) &&
    !/^(?:(?:US|STATE|CA|CALIFORNIA)\s+)?(?:HWY|HIGHWAY|SR|US|I|INTERSTATE|RTE|ROUTE)\s+\d+[A-Z]?$/.test(name)
  if (!/[A-Z]/.test(name) || tokens.some(s => direction.test(s)) || trailingNumber ||
      /\b(?:ST|STREET|AVE|AVENUE|RD|ROAD|BLVD|BOULEVARD|WAY|DR|DRIVE|PL|PLACE|CT|COURT|LN|LANE|CIR|CIRCLE|PKWY|PARKWAY|TER|TERRACE|LOOP|TRL|TRAIL|SQ|ALY|EXPY|PLZ|MALL|WALK|PATH) \d/.test(name)) {
    return { ok: false, reason: 'AMBIGUOUS_STREET_NAME' }
  }
  return {
    ok: true,
    value: {
      street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
      street_name: name, street_suffix_type: suffix ?? null, route_number: null, unit_identifier: identifier,
      city_name: town ?? null, county_name: 'Sacramento', state_code: 'CA', country_code: 'US',
      postal_code: zip?.[1] ?? null, plus_four_postal_code: zip?.[2] ?? null,
    },
  }
}

const endpoint = 'https://services1.arcgis.com/5NARefyPVtAeuJPU/arcgis/rest/services/Permits/FeatureServer/0/query'

// Pacific time under the US DST rules in force since 2007.
function issueDate(ms) {
  if (ms == null) return { ok: true, value: null }
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return { ok: false, reason: 'INVALID_PERMIT_DATE' }
  const year = new Date(ms).getUTCFullYear()
  if (!(year >= 2007 && year <= 9999)) return { ok: false, reason: 'UNSUPPORTED_PERMIT_YEAR' }
  const sunday = (month, day, hour) => {
    const start = Date.UTC(year, month, day, hour)
    return start + ((7 - new Date(start).getUTCDay()) % 7) * 86400000
  }
  const daylight = ms >= sunday(2, 8, 10) && ms < sunday(10, 1, 9)
  return { ok: true, value: new Date(ms - (daylight ? 7 : 8) * 3600000).toISOString().slice(0, 10) }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const captures = input?.captures?.captures
  if (!Array.isArray(captures)) throw Error('Expected permit capture list')
  const permitCaptures = captures.filter(c => c?.name === 'permit')
  const request = permitCaptures.length === 1 ? permitCaptures[0]?.request : null
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw Error('Expected single permit capture with originating request')
  }
  const captureDoc = input?.capture_documents?.permit
  if (typeof captureDoc !== 'string' || !captureDoc) {
    throw Error('Expected embedded source_document for permit (--embed-captures)')
  }
  if (input?.parcel?.parcel_identifier != null && typeof input.parcel.parcel_identifier !== 'string') {
    throw Error('input.parcel.parcel_identifier must be a string')
  }
  const where = request.multiValueQueryString?.where
  if (request.url !== endpoint || request.method !== 'GET' || !Array.isArray(where) ||
      where.length !== 1 || typeof where[0] !== 'string' || !/^OBJECTID=[1-9]\d*$/.test(where[0])) {
    throw Error('Permit capture request contract mismatch')
  }

  const data = JSON.parse(await readCapture('permit'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw Error('Permit capture must be a JSON object')
  }
  if (data.error) return reject('ARCGIS_ERROR_RESPONSE')
  if (data.exceededTransferLimit) return reject('TRUNCATED_PERMIT_CAPTURE')
  if (!Array.isArray(data.features)) return reject('MALFORMED_PERMIT_CAPTURE')
  if (data.features.length === 0) return reject('MISSING_PERMIT_RECORD')
  if (data.features.length > 1) return reject('MULTIPLE_PERMIT_RECORDS')
  const record = data.features[0]?.attributes
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return reject('MALFORMED_PERMIT_CAPTURE')
  }
  if (!Number.isSafeInteger(record.OBJECTID) || where[0] !== 'OBJECTID=' + record.OBJECTID) {
    return reject('OBJECTID_MISMATCH')
  }
  if (typeof record.Application !== 'string' || !record.Application.trim()) {
    return reject('MISSING_PERMIT_NUMBER')
  }
  if (typeof record.Parcel_Number !== 'string' || !/^\d{14}$/.test(record.Parcel_Number)) {
    return reject('INVALID_PARCEL_IDENTIFIER')
  }
  if (input?.parcel?.parcel_identifier && input.parcel.parcel_identifier !== record.Parcel_Number) {
    return reject('PARCEL_IDENTIFIER_MISMATCH')
  }

  const issuedRes = issueDate(record.ISSUED_DATE)
  if (!issuedRes.ok) {
    return reject(issuedRes.reason === 'INVALID_PERMIT_DATE' ? 'INVALID_ISSUE_DATE' : issuedRes.reason)
  }
  if (!issuedRes.value) return reject('INVALID_ISSUE_DATE')
  const appliedRes = issueDate(record.APPLIED_DATE)
  if (!appliedRes.ok) return reject(appliedRes.reason)
  const finaledRes = issueDate(record.FINALED_DATE)
  if (!finaledRes.ok) return reject(finaledRes.reason)

  const applied = appliedRes.value
  const issued = issuedRes.value
  const finaled = finaledRes.value
  if ((applied && applied > issued) || (finaled && finaled < issued)) {
    return reject('INCONSISTENT_PERMIT_DATES')
  }

  if (record.Address == null) return reject('MISSING_SITUS_ADDRESS')
  if (typeof record.Address !== 'string') return reject('INVALID_SITUS_ADDRESS')
  const rawAddress = record.Address.trim()
  if (!rawAddress) return reject('MISSING_SITUS_ADDRESS')
  const parts = /^(.*?),\s*([^,]+),\s*CA\s+(\d{5}(?:-?\d{4})?)$/i.exec(rawAddress)
  if (!parts) return reject('INVALID_SITUS_ADDRESS')
  const siteRes = parseAddress(parts[1], parts[2], parts[3])
  if (!siteRes.ok) return reject(siteRes.reason)
  const site = siteRes.value

  const activity = String(record.ActivityCode || '')
  const categories = [
    [/demolition|wreck/i, 'Demolition'], [/re-?roof/i, 'Roofing'], [/solar/i, 'Solar'],
    [/electric/i, 'Electrical'], [/plumbing/i, 'Plumbing'], [/hvac/i, 'MechanicalHVAC'],
    [/pool|spa\b/i, 'PoolSpaInstallation'], [/^\s*(?:[A-Z0-9]+\s+)?(?:BUILDING )?ADDITION\b/i, 'BuildingAddition'],
  ]
  const matches = categories.filter(([pattern]) => pattern.test(activity))
  const type = matches.length === 1 && !activity.includes('/') ? matches[0][1] : null
  const statuses = {
    Completed: 'Completed', Finaled: 'Completed', Issued: 'Permitted', Cancelled: 'Cancelled',
    Withdrawn: 'Cancelled', 'On Hold': 'OnHold', 'In Progress': 'InProgress',
  }
  const status = Object.hasOwn(statuses, record.Application_Status) ? statuses[record.Application_Status] : null

  async function source(name, entities) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, captureDoc)
    for (const entity of entities) await link(entity + '_has_source_http_request', entity, key)
  }

  await writeJson('property_improvement', {
    permit_number: record.Application,
    application_received_date: applied,
    permit_issue_date: issued,
    permit_close_date: finaled,
    improvement_type: type ?? null,
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
  })
  await writeJson('normalized_address', site)
  await writeJson('parcel', { parcel_identifier: record.Parcel_Number })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await source('permit', ['property_improvement', 'parcel', 'normalized_address'])
}
