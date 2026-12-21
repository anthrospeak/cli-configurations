// City of Brownsville GIS issued building permits via Esri ArcGIS, item a5122ab2c954471c90956cfecd5ee5f3.
// https://www.esri.com/en-us/legal/overview. DateOnly fields are local calendar days.
const url =
  'https://services2.arcgis.com/6oaLMZEZlktbQpyi/arcgis/rest/services/Issued_Building_Permits_view/FeatureServer/0/query'
const fields = 'PermitNumber,IssuedDate,SubmitDate,PermitType,PermitStatus,Address'
const day = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  v > '1900-01-01' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
function selector(r) {
  return (
    Object.keys(r ?? {})
      .sort()
      .join() === 'IssuedDate,PermitNumber' &&
    day(r.IssuedDate) &&
    typeof r.PermitNumber === 'string' &&
    /^[A-Z0-9][A-Z0-9-]{1,49}$/.test(r.PermitNumber)
  )
}
function query(r) {
  return {
    where: ["PermitNumber = '" + r.PermitNumber + "' AND IssuedDate = DATE '" + r.IssuedDate + "'"],
    outFields: [fields],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function permit(d, r) {
  if (
    d?.error ||
    d?.exceededTransferLimit ||
    !Array.isArray(d?.features) ||
    d.features.length !== 1
  )
    return null
  const p = d.features[0]?.attributes
  if (
    !p ||
    p.PermitNumber !== r.PermitNumber ||
    p.IssuedDate !== r.IssuedDate ||
    Object.keys(p).length !== fields.split(',').length ||
    !fields.split(',').every((k) => p[k] === null || typeof p[k] === 'string')
  )
    return null
  return p
}
const clean = (v) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const suffixes =
  /^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|PT|BND|PATH|RUN|WALK|PASS|XING)$/
const dir = /^(?:[NS][EW]?|[EW])$/
function address(r) {
  const m = /^(.+) (BROWNSVILLE),? (?:TEXAS|TX) (785\d\d)(?:-(\d{4}))?$/.exec(clean(r.Address))
  if (!m) return null
  const line = m[1],
    city = m[2]
  const unit = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  if (unit && /^(?:0+|NONE|UNKNOWN|TBD|NULL|NA)$/.test(unit[1])) return null
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift()
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const end = words.pop(),
    suffix =
      {
        TRAIL: 'TRL',
        STREET: 'ST',
        DRIVE: 'DR',
        CIRCLE: 'CIR',
        ROAD: 'RD',
        LANE: 'LN',
        AVENUE: 'AVE',
      }[end] ?? end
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
    state_code: 'TX',
    county_name: 'Cameron',
    city_name: city,
    postal_code: m[3],
    plus_four_postal_code: m[4] ?? null,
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
  Mechanical: 'MechanicalHVAC',
  Electrical: 'Electrical',
  Gas: 'GasInstallation',
  Plumbing: 'Plumbing',
  Repairs: 'GeneralBuilding',
  Demolition: 'Demolition',
  Roofing: 'Roofing',
  Fence: 'Fencing',
  Addition: 'BuildingAddition',
  Remodel: 'GeneralBuilding',
  'Swimming Pool': 'PoolSpaInstallation',
  Solar: 'Solar',
}
const actions = {
  Repairs: 'Repair',
  Demolition: 'Remove',
  Addition: 'Addition',
  Remodel: 'Alteration',
  'New Construction': 'New',
}
const statuses = {
  'Closed - Complete': 'Completed',
  'Closed - Completed': 'Completed',
  'Inspection Phase': 'InProgress',
  Issued: 'Permitted',
  Cancelled: 'Cancelled',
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
  const m = /^PermitNumber = '([^']+)' AND IssuedDate = DATE '([^']+)'$/.exec(q?.where?.[0])
  const row = { PermitNumber: m?.[1], IssuedDate: m?.[2] }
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
      .map(
        ([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27').replaceAll('%20', '+'),
      )
      .join('&')
  if (meta.sourceUrl !== href) return ctx.reject('INVALID_PERMIT_SOURCE')
  let rows
  try {
    rows = JSON.parse(ctx.readCaptureBytes('permit').toString())
  } catch {
    return ctx.reject('INVALID_PERMIT_JSON')
  }
  if ([429, 502, 503, 504].includes(rows?.error?.code)) return ctx.retry('PERMIT_UNAVAILABLE')
  const r = permit(rows, row)
  if (!r) return ctx.reject('PERMIT_ID_OR_DATE_CONFLICT')
  if (!r.PermitType?.trim()) return ctx.reject('MISSING_PERMIT_TYPE')
  const match = /^(Residential|Commercial) (.+) Permit$/.exec(r.PermitType)
  const type = match?.[2]
  const kind = type === 'New Construction' ? match[1] + 'Construction' : pick(kinds, type)
  if (!kind) return ctx.skip('UNSUPPORTED_PERMIT_TYPE')
  const site = address(r)
  if (!site) return ctx.reject('INVALID_PERMIT_SITE')
  if (
    r.IssuedDate > new Date().toISOString().slice(0, 10) ||
    (r.SubmitDate != null && (!day(r.SubmitDate) || r.SubmitDate > r.IssuedDate))
  )
    return ctx.reject('PERMIT_CHRONOLOGY_CONFLICT')
  const improvement = {
    permit_number: r.PermitNumber,
    permit_issue_date: r.IssuedDate,
    application_received_date: r.SubmitDate,
    completion_date: null,
    contractor_type: null,
    improvement_type: kind,
    improvement_action: pick(actions, type),
    improvement_status: pick(statuses, r.PermitStatus),
  }
  function trace(key, entity, field) {
    ctx.map('permit', ['features', 0, 'attributes', key], { entity, field })
  }
  for (const [field, key] of Object.entries({
    permit_number: 'PermitNumber',
    permit_issue_date: 'IssuedDate',
    application_received_date: 'SubmitDate',
    improvement_type: 'PermitType',
    improvement_action: 'PermitType',
    improvement_status: 'PermitStatus',
  }))
    if (improvement[field] != null) trace(key, 'property_improvement', field)
  for (const [f, v] of Object.entries(site))
    if (v != null) trace('Address', 'normalized_address', f)
  const link = (type, from, to) => ctx.writeRelationship({ name: type, type, from, to })
  await ctx.writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  for (const [k, v] of Object.entries({
    normalized_address: site,
    property_improvement: improvement,
    file: {
      name: 'City of Brownsville issued permit via Esri ArcGIS',
      original_url: href,
      file_format: null,
    },
  })) {
    await ctx.writeJson(k, v)
    await link(k + '_has_source_http_request', k, 'source_http_request')
  }
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
}
