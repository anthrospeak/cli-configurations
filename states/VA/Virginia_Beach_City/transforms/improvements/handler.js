// City of Virginia Beach public Building Permits, issue dates are DateOnly.
// Exclude CreatedBy and free text. Fetch all hits for a permit and fail closed
// if the public layer has more than one matching feature.
const url =
  'https://services2.arcgis.com/CyVvlIiUfRBmMQuu/arcgis/rest/services/Building_Permits/FeatureServer/0/query'
const prefix = 'Building_Permits_'
const number = prefix + 'PermitNumber',
  day = prefix + 'IssueDate'
const fields = [
  'Parcels_FeatureToPoint_PROP_ADD',
  ...'PermitNumber PermitType ConstructionTy WorkType ApplicationDat IssueDate FinalDate Status StreetAddress AddressUnit City State Zip GPIN_Text'
    .split(' ')
    .map((k) => prefix + k),
]
const valid = (id) => typeof id === 'string' && /^[A-Z0-9][A-Z0-9-]{2,39}$/.test(id)
const date = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
function query(id, issued) {
  return {
    where: [number + "='" + id + "' AND " + day + " = DATE '" + issued + "'"],
    outFields: [fields.join(',')],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function matches(data, id, issued) {
  const a = data?.features?.[0]?.attributes
  return (
    valid(id) &&
    date(issued) &&
    !data.error &&
    !data.exceededTransferLimit &&
    Array.isArray(data.features) &&
    data.features.length === 1 &&
    a?.[number] === id &&
    a[day] === issued &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}
const direction = /^(?:[NS][EW]?|[EW])$/
function address(number, pre, street, type, post, unit, city, zip, plus) {
  const long = {
    AV: 'Ave',
    AVENUE: 'Ave',
    STREET: 'St',
    ROAD: 'Rd',
    COURT: 'Ct',
    BOULEVARD: 'Blvd',
    LANE: 'Ln',
    DRIVE: 'Dr',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    TERRACE: 'Ter',
    SQUARE: 'Sq',
    HIGHWAY: 'Hwy',
    CRESCENT: 'Cres',
    TRAIL: 'Trl',
    POINT: 'Pt',
    COVE: 'Cv',
    CROSSING: 'Xing',
    WALK: 'Walk',
    EXTENSION: 'Ext',
  }
  const suffix = Object.hasOwn(long, type)
    ? long[type]
    : type.slice(0, 1) + type.slice(1).toLowerCase()
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(N|S|W|E|NW|NE|SW|SE|UNADDRESSED|UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|TBD|NONE|NULL|NO NAME|TEMPORARY|PENDING|UNAVAILABLE|PO BOX|P O BOX|APT|UNIT|LOT|STE|SUITE|BLDG|BLOCK|AND)\b/.test(
      street,
    ) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    !/^(Ave|St|Rd|Ct|Blvd|Ln|Dr|Pl|Cir|Pkwy|Ter|Sq|Hwy|Cres|Trl|Pt|Cv|Xing|Walk|Way|Loop|Run|Park|Mews|Row|Plz|Path|Cmn|Trce|Rdg|Vw|Hts|Lndg|Ext)$/.test(
      suffix,
    ) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(NONE|NULL|UNKNOWN|TBD|0+)$/.test(unit)))
  )
    return null
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    state_code: 'VA',
    country_code: 'US',
    county_name: 'Virginia Beach city',
  }
}
const clean = (v) => (typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, ' ') : '')
export async function handler(ctx) {
  const { input, writeJson, writeRelationship, reject, block, skip } = ctx
  const archive = input.captures,
    c = archive?.captures?.[0],
    req = c?.request,
    id = archive?.request_identifier
  if (
    !Array.isArray(archive?.captures) ||
    archive.captures.length !== 1 ||
    c?.name !== 'permit' ||
    c.type !== 'json' ||
    c.path !== 'captures/permit.json' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    !valid(id) ||
    archive.assembly ||
    c.provenance
  )
    return reject('INVALID_PERMIT_CAPTURE')
  if (!input.capture_documents?.permit) return block('EMBED_CAPTURES_REQUIRED')
  const raw = ctx.readCaptureBytes('permit').toString()
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return reject('INVALID_JSON')
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('GIS_UNAVAILABLE')
  const a = data?.features?.[0]?.attributes,
    issued = a?.[day]
  if (!matches(data, id, issued)) return reject('INVALID_PERMIT_ROWS')
  const q = req.multiValueQueryString,
    expected = query(id, issued)
  if (
    !q ||
    Object.keys(q).length !== 5 ||
    !Object.keys(expected).every((k) => JSON.stringify(q[k]) === JSON.stringify(expected[k])) ||
    Object.keys(req).sort().join() !== 'method,multiValueQueryString,url'
  )
    return reject('INVALID_PERMIT_QUERY')
  const source =
    url +
    '?' +
    Object.entries(q)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27'))
      .join('&')
  if (source.replaceAll('%20', '+') !== archive.sourceUrl) return reject('SOURCE_URL_CONFLICT')
  const p = Object.fromEntries(
    Object.entries(a)
      .filter(([k]) => k.startsWith(prefix))
      .map(([k, v]) => [k.slice(prefix.length), v]),
  )
  const pin = p.GPIN_Text
  if (typeof pin !== 'string' || !/^\d{14}$/.test(pin) || /^0+$/.test(pin))
    return reject('INVALID_GPIN')
  const line = clean(p.StreetAddress),
    unit = clean(p.AddressUnit).replace(/^(?:APT |UNIT |STE |SUITE |#)/, ''),
    other = clean(a.Parcels_FeatureToPoint_PROP_ADD)
  if (
    !line ||
    !other ||
    (unit
      ? ![' STE ', ' UNIT ', ' APT ', ' #'].some((sep) => other === line + sep + unit)
      : other !== line) ||
    !(p.AddressUnit == null || typeof p.AddressUnit === 'string') ||
    (!unit && clean(p.AddressUnit))
  )
    return reject('PERMIT_SITE_CONFLICT')
  const words = line.split(' '),
    house = words.shift(),
    pre = direction.test(words[0]) ? words.shift() : '',
    post = direction.test(words[words.length - 1]) ? words.pop() : '',
    type = words.pop() || ''
  const city = clean(p.City)
  if (
    city !== 'VIRGINIA BEACH' ||
    clean(p.State) !== 'VA' ||
    !Number.isInteger(p.Zip) ||
    !/^234\d\d$/.test(String(p.Zip))
  )
    return reject('INVALID_PERMIT_LOCALITY')
  const site = address(house, pre, words.join(' '), type, post, unit, city, String(p.Zip), null)
  if (!site) return reject('INVALID_PERMIT_ADDRESS')
  const applied = p.ApplicationDat,
    closed = p.FinalDate,
    today = new Date().toISOString().slice(0, 10)
  if (
    issued > today ||
    (applied != null && (!date(applied) || applied > issued)) ||
    (closed != null && (!date(closed) || closed < issued || closed > today || p.Status !== 'Final'))
  )
    return reject('INVALID_PERMIT_DATES')
  const kinds = {
    Building: 'GeneralBuilding',
    Electrical: 'Electrical',
    Plumbing: 'Plumbing',
    Mechanical: 'MechanicalHVAC',
    Demolition: 'Demolition',
    Gas: 'GasInstallation',
    Roofing: 'Roofing',
    Fence: 'Fencing',
  }
  if (!clean(p.PermitType)) return reject('MISSING_PERMIT_TYPE')
  if (!Object.hasOwn(kinds, p.PermitType)) return skip('UNSUPPORTED_PERMIT_TYPE')
  let kind = kinds[p.PermitType]
  const work = clean(p.WorkType),
    actions = {
      NEW: 'New',
      REPLACEMENT: 'Replacement',
      REPAIR: 'Repair',
      ALTERATION: 'Alteration',
      ADDITION: 'Addition',
      REMOVAL: 'Remove',
    }
  const action = Object.hasOwn(actions, work) ? actions[work] : null
  if (p.PermitType === 'Building') {
    if (action === 'Addition') kind = 'BuildingAddition'
    if (action === 'New' && ['Residential', 'Commercial'].includes(p.ConstructionTy))
      kind = p.ConstructionTy + 'Construction'
  }
  const status =
    p.Status === 'Final'
      ? 'Completed'
      : p.Status === 'Active'
        ? 'Permitted'
        : ['Cancelled', 'Revoked', 'Withdrawn'].includes(p.Status)
          ? 'Cancelled'
          : null
  const result = {
    permit_number: id,
    permit_issue_date: issued,
    application_received_date: applied,
    permit_close_date: closed,
    improvement_type: kind,
    improvement_status: status,
    improvement_action: action,
    contractor_type: null,
    completion_date: null,
  }
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + type + '_' + from + '_' + to, type, from, to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  const trace = (k, entity, field) =>
    ctx.map('permit', ['features', 0, 'attributes', prefix + k], { entity, field })
  for (const [k, field] of Object.entries({
    PermitNumber: 'permit_number',
    IssueDate: 'permit_issue_date',
    PermitType: 'improvement_type',
    WorkType: 'improvement_action',
    Status: 'improvement_status',
    ApplicationDat: 'application_received_date',
    FinalDate: 'permit_close_date',
  }))
    if (result[field] != null) trace(k, 'property_improvement', field)
  if (kind.endsWith('Construction'))
    trace('ConstructionTy', 'property_improvement', 'improvement_type')
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
  ])
    if (site[field]) trace('StreetAddress', 'normalized_address', field)
  for (const [k, field] of Object.entries({
    AddressUnit: 'unit_identifier',
    City: 'city_name',
    State: 'state_code',
    Zip: 'postal_code',
  }))
    if (site[field]) trace(k, 'normalized_address', field)
  trace('GPIN_Text', 'parcel', 'parcel_identifier')
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', site)
  await emit('property_improvement', result)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', {
    name: 'Virginia Beach permit ' + id,
    document_type: 'BuildingPermit',
    original_url: source,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  await emit('parcel', { parcel_identifier: pin })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
}
