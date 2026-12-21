// City of College Station Open Data, Permits - Master Dataset. Dates are local calendar values.
const url = 'https://data.cstx.gov/resource/hrbn-znt6.json'
const fields =
  'id,permit_number,issued_date,applied_date,permit_type,permit_subtype,current_status,address_1,address_2,city,state,zip,site_apn'
function timestamp(v) {
  return (
    typeof v === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}$/.test(v) &&
    Number.isFinite(Date.parse(v + 'Z')) &&
    new Date(v + 'Z').toISOString() === v + 'Z'
  )
}
function selector(r) {
  return (
    Object.keys(r ?? {})
      .sort()
      .join() === 'id,issued_date,permit_number' &&
    timestamp(r.issued_date) &&
    typeof r.id === 'string' &&
    /^[A-Z0-9_-]{1,20}:\d{1,32}$/i.test(r.id) &&
    typeof r.permit_number === 'string' &&
    /^[A-Z0-9][A-Z0-9./-]{0,63}$/i.test(r.permit_number)
  )
}
function query(r) {
  return {
    $select: [fields],
    id: [r.id],
    permit_number: [r.permit_number],
    issued_date: [r.issued_date],
    $limit: ['2'],
  }
}
function matches(rows, r) {
  if (!Array.isArray(rows) || rows.length !== 1) return false
  const x = rows[0]
  return (
    x?.id === r.id &&
    x.permit_number === r.permit_number &&
    x.issued_date === r.issued_date &&
    Object.keys(x).every((k) => fields.split(',').includes(k) && typeof x[k] === 'string')
  )
}
const clean = (v) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const suffixes =
  /^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|PT|BND|PATH|RUN|WALK|PASS|XING)$/
const dir = /^(?:[NS][EW]?|[EW])$/
function address(r) {
  const city = clean(r.city),
    state = clean(r.state),
    zip = /^(778(?:40|41|42|43|44|45))(?:-?(\d{4}))?$/.exec(clean(r.zip))
  if (city !== 'COLLEGE STATION' || state !== 'TX' || !zip) return null
  const line = clean(r.address_1)
  const unit = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  const second = clean(r.address_2).replace(/^(?:(?:APT|UNIT|STE|SUITE) )?#?\s*/, '')
  if (
    (second && second !== unit?.[1]) ||
    (unit && /^(?:0+|NONE|UNKNOWN|TBD|NULL|NA)$/.test(unit[1]))
  )
    return null
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift()
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffix = words.pop()
  const street = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5}/.test(number) ||
    !suffixes.test(suffix) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /^\d+ /.test(street) ||
    words.some((w) => dir.test(w)) ||
    suffixes.test(words.at(-1)) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BOX|BLDG|AND|OR|AT|UNKNOWN|NONE|NULL|NA|N A|NOT AVAILABLE|VACANT|TBD|UNASSIGNED|UNNAMED|NO NAME|MULTIPLE|VARIOUS|REDACTED|CONFIDENTIAL|TEST|MISSING)\b|^X+$/.test(
      street,
    )
  )
    return null
  return {
    country_code: 'US',
    state_code: state,
    county_name: 'Brazos',
    city_name: city,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: street,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
  }
}
const kinds = {
  Demolition: 'Demolition',
  Electrical: 'Electrical',
  'Electrical Pool': 'Electrical',
  Mechanical: 'MechanicalHVAC',
  'Mechanical Changeout': 'MechanicalHVAC',
  'Plumbing No Gas': 'Plumbing',
  'Plumbing Gas': 'Plumbing',
  'Plumbing Changeout': 'Plumbing',
  Residential: 'ResidentialConstruction',
  'Commercial New': 'CommercialConstruction',
  'Commercial Addition Attached': 'BuildingAddition',
  'Residential Addition Attached': 'BuildingAddition',
  Reroof: 'Roofing',
  Pool: 'PoolSpaInstallation',
  'Lawn Irrigation': 'LandscapeIrrigation',
  Driveway: 'DrivewayPermit',
  'Remodel / Renovation': 'GeneralBuilding',
}
const actions = {
  Demolition: 'Remove',
  'Mechanical Changeout': 'Replacement',
  'Plumbing Changeout': 'Replacement',
  'Commercial New': 'New',
  'Commercial Addition Attached': 'Addition',
  'Residential Addition Attached': 'Addition',
  'Remodel / Renovation': 'Alteration',
}
const subtypes = {
  Repair: 'Repair',
  New: 'New',
  Replacement: 'Replacement',
  Addition: 'Addition',
  Remodel: 'Alteration',
}
const statuses = {
  Issued: 'Permitted',
  Finaled: 'Completed',
  Cancelled: 'Cancelled',
  Canceled: 'Cancelled',
  'On Hold': 'OnHold',
}
function pick(map, key) {
  return Object.hasOwn(map, key) ? map[key] : null
}
export async function handler(ctx) {
  const meta = ctx.input.captures,
    cap = meta?.captures?.[0],
    req = cap?.request,
    q = req?.multiValueQueryString
  if (
    !Array.isArray(meta?.captures) ||
    meta.captures.length !== 1 ||
    cap.name !== 'permit' ||
    cap.type !== 'json' ||
    cap.path !== 'captures/permit.json'
  )
    return ctx.reject('INVALID_PERMIT_CAPTURE')
  const doc = ctx.input.capture_documents?.permit
  if (!doc) return ctx.block('EMBED_CAPTURES_REQUIRED')
  const row = {
    id: q?.id?.[0],
    permit_number: q?.permit_number?.[0],
    issued_date: q?.issued_date?.[0],
  }
  if (
    !selector(row) ||
    req.method !== 'GET' ||
    req.url !== url ||
    Object.keys(req).sort().join() !== 'method,multiValueQueryString,url' ||
    meta.request_identifier != null
  )
    return ctx.reject('INVALID_PERMIT_REQUEST')
  const expected = query(row)
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    )
  )
    return ctx.reject('INVALID_PERMIT_REQUEST')
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(([k, [v]]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&')
  if (meta.sourceUrl !== href) return ctx.reject('INVALID_PERMIT_SOURCE')
  let rows
  try {
    rows = JSON.parse(ctx.readCaptureBytes('permit').toString())
  } catch {
    return ctx.reject('INVALID_PERMIT_JSON')
  }
  if (!matches(rows, row)) return ctx.reject('PERMIT_ID_OR_DATE_CONFLICT')
  const r = rows[0],
    kind = pick(kinds, r.permit_type)
  if (!r.permit_type?.trim()) return ctx.reject('MISSING_PERMIT_TYPE')
  if (!kind) return ctx.skip('UNSUPPORTED_PERMIT_TYPE')
  const site = address(r)
  if (!site) return ctx.reject('INVALID_PERMIT_SITE')
  if (
    !/^\d{6}-\d{4}-\d{4}$/.test(r.site_apn) ||
    !/[1-9]/.test(r.site_apn) ||
    (ctx.input.parcel?.parcel_identifier != null &&
      ctx.input.parcel.parcel_identifier !== r.site_apn)
  )
    return ctx.reject('INVALID_SITE_APN')
  if (
    r.issued_date.slice(0, 10) > new Date().toISOString().slice(0, 10) ||
    r.issued_date < '1989-01-01' ||
    (r.applied_date != null &&
      (!timestamp(r.applied_date) || r.applied_date.slice(0, 10) > r.issued_date.slice(0, 10)))
  )
    return ctx.reject('PERMIT_CHRONOLOGY_CONFLICT')
  const action = pick(actions, r.permit_type),
    sub = pick(subtypes, r.permit_subtype)
  if (action && sub && action !== sub) return ctx.reject('PERMIT_ACTION_CONFLICT')
  const improvement = {
    permit_number: r.permit_number,
    permit_issue_date: r.issued_date.slice(0, 10),
    application_received_date: r.applied_date?.slice(0, 10) ?? null,
    completion_date: null,
    contractor_type: null,
    improvement_type: kind,
    improvement_action: action ?? sub,
    improvement_status: pick(statuses, r.current_status),
  }
  function trace(key, entity, field) {
    ctx.map('permit', [0, key], { entity, field })
  }
  for (const [field, key] of Object.entries({
    permit_number: 'permit_number',
    permit_issue_date: 'issued_date',
    application_received_date: 'applied_date',
    improvement_type: 'permit_type',
    improvement_action: action ? 'permit_type' : 'permit_subtype',
    improvement_status: 'current_status',
  }))
    if (improvement[field] != null) trace(key, 'property_improvement', field)
  trace('site_apn', 'parcel', 'parcel_identifier')
  const origins = {
    postal_code: 'zip',
    plus_four_postal_code: 'zip',
    city_name: 'city',
    state_code: 'state',
    country_code: 'state',
    county_name: 'city',
  }
  for (const [f, v] of Object.entries(site))
    if (v != null) trace(origins[f] ?? 'address_1', 'normalized_address', f)
  if (site.unit_identifier && r.address_2)
    trace('address_2', 'normalized_address', 'unit_identifier')
  const link = (type, from, to) => ctx.writeRelationship({ name: type, type, from, to })
  await ctx.writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  for (const [k, v] of Object.entries({
    parcel: { parcel_identifier: r.site_apn },
    normalized_address: site,
    property_improvement: improvement,
    file: { name: 'City of College Station issued permit', original_url: href, file_format: null },
  })) {
    await ctx.writeJson(k, v)
    await link(k + '_has_source_http_request', k, 'source_http_request')
  }
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
}
