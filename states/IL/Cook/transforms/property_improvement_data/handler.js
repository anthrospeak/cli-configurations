const source = 'permit'
const url = 'https://data.cityofchicago.org/resource/ydr8-5enu.json'
function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
function identity(id, permit, day) {
  if (
    ![id, permit].every(
      (x) =>
        typeof x === 'string' && /^[A-Z0-9-]{1,40}$/.test(x) && /\d/.test(x),
    ) ||
    !validDate(day)
  )
    throw invalidSourceRecord;
  return { request_identifier: id, permit_: permit, issue_date: day }
}
function check(rows, id, permit, day) {
  identity(id, permit, day)
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    rows[0].id !== id ||
    rows[0].permit_ !== permit ||
    rows[0].issue_date !== day + 'T00:00:00.000'
  )
    throw invalidSourceRecord;
  return rows[0]
}

const clean = (x) =>
  typeof x === 'string' ? x.trim().toUpperCase().replace(/\s+/g, ' ') : ''
function address(line, unit = null, city = null, zip = null, extra = null) {
  const parts = clean(line).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(N|E|S|W|NE|NW|SE|SW)$/
  const pre =
    parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post =
    parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const full = {
    STREET: 'ST',
    AVENUE: 'AVE',
    ROAD: 'RD',
    DRIVE: 'DR',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    COURT: 'CT',
    LANE: 'LN',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
  }
  const end = parts.at(-1)
  const suffix =
    'St Ave Rd Dr Blvd Pl Ct Ln Pkwy Ter Cir Way Sq Trl Hwy Plz Path Walk Aly Expy Row Cres Loop'
      .split(' ')
      .find((v) => v.toUpperCase() === (full[end] || end))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  // Reject stray locality or unit text after an apparent suffix.
  if (
    /\S ST /.test(name) ||
    (/\b(AVE|AVENUE|STREET|ROAD|RD|BLVD|LANE|LN|DRIVE|DR|PL|CT|HWY) /.test(
      name,
    ) &&
      !/^AVENUE [A-Z]$/.test(name))
  )
    throw invalidSourceRecord;
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    direction.test(name) ||
    /^(?:ST|STREET|AVE|AVENUE|ROAD|RD|DR|DRIVE|CT|BLVD|PL|LN)$/.test(name) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '\-]+$/.test(name) ||
    /\b(APT|STE|SUITE|UNIT|FLOOR|FL|REAR)\b/.test(name) ||
    / \d+$/.test(name) ||
    /\b(UNKNOWN|UNASSIGNED|NOT APPLICABLE|NOT PROVIDED|NO STREET|UNDEVELOPED|ADDRESS PENDING|UNINCORPORATED AREA|UNDISCLOSED|CONFIDENTIAL|MASKED|UNDETERMINED|REDACTED|VACANT|NO ADDRESS|NO NAME|NOT AVAILABLE|UNAVAILABLE|NOT ASSIGNED|UNNAMED|NO SITUS|TBD|NONE|NULL|NA|WITHHELD|MISSING|PLACEHOLDER)\b/.test(
      [name, unit, city].join(' '),
    ) ||
    (unit !== null && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    (city !== null && !/^[A-Z][A-Z '\-]*$/.test(city)) ||
    (zip !== null && !/^60\d{3}$/.test(zip)) ||
    (extra !== null && !/^\d{4}$/.test(extra))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'IL',
    county_name: 'Cook',
    city_name: city,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    postal_code: zip,
    plus_four_postal_code: extra,
    unit_identifier: unit,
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
  if (captures.length !== 1 || captures[0].name !== source)
    throw invalidSourceRecord;
  const req = captures[0].request
  if (req.method !== 'GET' || req.url !== url)
    throw Error('Unexpected source request')
  const data = JSON.parse(await readCapture(source))
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const emit = async (type, value, key = type) => {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[source],
  )

  const q = req.multiValueQueryString
  if (
    input.captures.request_identifier !== q.id?.[0] ||
    Object.keys(q).sort().join() !== 'id,issue_date,permit_' ||
    Object.values(q).some((v) => v.length !== 1) ||
    !q.issue_date[0].endsWith('T00:00:00.000')
  )
    throw invalidSourceRecord;
  const r = check(data, q.id[0], q.permit_[0], q.issue_date[0].slice(0, 10))
  if (
    !/^PERMIT\s*[-–]/.test(r.permit_type) ||
    !/^\d+[A-Z]?$/.test(r.street_number) ||
    !clean(r.street_name) ||
    !['N', 'E', 'S', 'W'].includes(r.street_direction)
  )
    throw invalidSourceRecord;
  // Contact cities and ZIPs are not job-site locality fields.
  if (
    /\b(?:APT|SUITE|UNIT|STE|APARTMENT)\s*(?:NO\.?\s*)?#?\s*[A-Z]?\d+\b/i.test(
      r.work_description || '',
    )
  )
    throw invalidSourceRecord;
  const site = address(
    [r.street_number, r.street_direction, r.street_name].join(' '),
  )
  if (site.street_pre_directional_text !== r.street_direction)
    throw invalidSourceRecord;
  const type = clean(
    r.work_type || r.permit_type.replace(/^PERMIT\s*[-–]\s*/, ''),
  )
  const description = clean(r.work_description)
  const types = [
    [/SOLAR/, 'Solar'],
    [/FENCE/, 'Fencing'],
    [/REROOF|ROOFING/, 'Roofing'],
    [/ELECTRIC/, 'Electrical'],
    [/FIRE ALARM|SPRINKLER|FIRE PROTECTION/, 'FireProtectionSystem'],
    [/PLUMBING/, 'Plumbing'],
    [/MECHANICAL|HVAC/, 'MechanicalHVAC'],
    [/WINDOWS|DOORS/, 'ExteriorOpeningsAndFinishes'],
    [/WRECKING|DEMOLITION/, 'Demolition'],
    [
      /NEW CONSTRUCTION|RENOVATION|ALTERATION|PORCH|MASONRY|GARAGE|INTERIOR WORK|REPAIR/,
      'GeneralBuilding',
    ],
    [/ADMINISTRATIVE CHANGE/, 'AdministrativeApproval'],
  ]
  const improvement_type =
    types.find(([pattern]) => pattern.test(type))?.[1] || null
  let action = null
  if (type === 'NEW CONSTRUCTION' || /^NEW (?!OR |AND )/.test(description))
    action = 'New'
  else if (improvement_type === 'Demolition') action = 'Remove'
  else if (/^(LIMITED )?REPAIR\b/.test(description)) action = 'Repair'
  else if (
    /^REPLACE\b/.test(description) ||
    type.includes('REPLACEMENT') ||
    type === 'REROOFING'
  )
    action = 'Replacement'
  else if (type === 'RENOVATION/ALTERATION') action = 'Alteration'
  const statuses = {
    COMPLETE: 'Completed',
    ACTIVE: 'Permitted',
    SUSPENDED: 'OnHold',
    CANCELLED: 'Cancelled',
    CANCELED: 'Cancelled',
  }
  const status = statuses[clean(r.permit_status)] || null
  const roles = Object.keys(r).filter((k) => /^contact_\d+_type$/.test(k))
  const contractors = roles.filter((k) => /\bCONTRACTOR\b/.test(clean(r[k])))
  const owner = roles.some((k) => clean(r[k]) === 'OWNER RESPONSIBLE FOR WORK')
  const general = contractors.some((k) =>
    /GENERAL CONTRACTOR/.test(clean(r[k])),
  )
  const permit = {
    permit_number: r.permit_,
    permit_issue_date: r.issue_date.slice(0, 10),
    improvement_status: status,
    improvement_type,
    improvement_action: action,
    completion_date: null,
    contractor_type: general
      ? 'GeneralContractor'
      : owner
        ? 'DIY'
        : contractors.length
          ? 'Specialist'
          : null,
  }
  if (owner && !general) permit.is_owner_builder = true
  if (r.application_start_date != null) {
    const start = r.application_start_date.slice(0, 10)
    if (!validDate(start) || start > permit.permit_issue_date)
      throw invalidSourceRecord;
    permit.application_received_date = start
  }
  if (r.total_fee != null) {
    const cents = (x) => {
      if (
        !/^\d+(?:\.\d{1,2})?$/.test(x) ||
        !Number.isSafeInteger(Math.round(Number(x) * 100))
      )
        throw Error('Invalid permit fee')
      return Math.round(Number(x) * 100)
    }
    const parts = [r.subtotal_paid, r.subtotal_unpaid, r.subtotal_waived]
    if (
      parts.every((v) => v != null) &&
      parts.reduce((s, v) => s + cents(v), 0) !== cents(r.total_fee)
    )
      throw Error('Conflicting fee totals')
    permit.fee = cents(r.total_fee) / 100
  }
  await emit('normalized_address', site)
  await emit('property_improvement', permit)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await emit('file', {
    name:
      'Chicago building permit ' +
      r.permit_ +
      ' — ' +
      (r.work_type || r.permit_type),
    original_url:
      url +
      '?id=' +
      r.id +
      '&permit_=' +
      r.permit_ +
      '&issue_date=' +
      encodeURIComponent(r.issue_date),
    document_type: 'BuildingPermit',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // PIN_LIST often identifies only a 10-digit land parcel. Never synthesize a unit suffix.
  if (r.pin_list != null) {
    const pins = r.pin_list.split('|').map((x) => x.trim().replace(/-/g, ''))
    if (pins.some((p) => !/^\d{10}(?:\d{4})?$/.test(p) || /^0+$/.test(p)))
      throw Error('Invalid permit PIN')
    if (pins.length !== 1)
      throw Error(
        'Multiple parcels cannot share a single permit parcel relationship',
      )
    const parcel_identifier = pins[0]
    await emit('parcel', { parcel_identifier })
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
    await emit('property', {
      parcel_identifier,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    })
    await link(
      'property_has_property_improvement',
      'property',
      'property_improvement',
    )
  }
  const companies = new Set()
  for (const k of contractors) {
    const name = clean(r[k.replace(/_type$/, '_name')])
    if (
      !/\b(LLC|L\.L\.C|LTD|INCORPORATED|INC|CORP|CORPORATION|COMPANY|LLP)\b/.test(
        name,
      ) ||
      companies.has(name)
    )
      continue
    companies.add(name)
    const key = await emit(
      'company',
      { name, sunbiz_document_number: null },
      'company_' + companies.size,
    )
    await link(
      'property_improvement_has_contractor',
      'property_improvement',
      key,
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
