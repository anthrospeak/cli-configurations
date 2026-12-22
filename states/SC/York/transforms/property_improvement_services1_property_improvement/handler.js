const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
}
function siteAddress(raw) {
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const street_suffix_type = suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    !street_suffix_type ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:UNKNOWN|UNK|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:UNKNOWN|NONE|NULL|TBD)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'York',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const requests = {}
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  for (const { name, request } of captures) {
    requests[name] = request
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }
  async function emit(type, key, value, source) {
    await writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + source,
    )
  }

  const request = requests.permit
  const data = JSON.parse(await readCapture('permit'))
  if (
    captures.length !== 1 ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1
  )
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  const day = (ms) => {
    if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Missing permit date')
    return new Date(ms).toISOString().slice(0, 10)
  }
  if (typeof r.PermitNumber !== 'string' || !/^\d{2,10}(?:-\d+)?$/.test(r.PermitNumber))
    throw invalidSourceRecord
  const approved = day(r.DateApproved)
  const next = day(Date.parse(approved) + 86400000)
  const where =
    'OBJECTID=' +
    r.OBJECTID +
    " AND PermitNumber='" +
    r.PermitNumber +
    "' AND DateApproved >= DATE '" +
    approved +
    "' AND DateApproved < DATE '" +
    next +
    "'"
  if (
    !Number.isSafeInteger(r.OBJECTID) ||
    !/^\d{2,10}(?:-\d+)?$/.test(r.PermitNumber) ||
    r.STATUS?.trim() !== 'APPROVED' ||
    request.multiValueQueryString.where.join() !== where
  )
    throw Error('Stormwater approval mismatch')
  const road = norm(r.RoadLocation).replace(
    /^([A-Z][A-Z ]+) \((\d+)\)$/,
    '$2 $1',
  )
  const address = siteAddress(road)
  const id = r.TaxmapIDVerified?.trim()
  if (id && !/^[0-9]{10}$/.test(id))
    throw invalidSourceRecord;
  const received = r.DateReceived == null ? null : day(r.DateReceived)
  if (received && received > approved) throw Error('Reversed permit dates')
  // DateApproved records plan approval. FinGradPermit is the final grading permit date.
  const issue = r.FinGradPermit == null ? null : day(r.FinGradPermit)
  if (issue && issue < approved) throw Error('Grading permit predates approval')
  const item = {
    permit_number: r.PermitNumber,
    improvement_type: 'SiteDevelopment',
    improvement_status: 'Permitted',
    contractor_type: null,
    application_received_date: received,
    permit_issue_date: issue,
    completion_date: null,
  }
  if (r.FeeDue != null) {
    if (!Number.isFinite(r.FeeDue) || r.FeeDue < 0)
      throw Error('Invalid permit fee')
    item.fee = r.FeeDue
  }
  await emit('property_improvement', 'property_improvement', item, 'permit')
  await emit('normalized_address', 'normalized_address', address, 'permit')
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  if (id) {
    await emit('parcel', 'parcel', { parcel_identifier: id }, 'permit')
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
