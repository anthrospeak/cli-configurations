const url = 'https://data.norfolk.gov/resource/fahm-yuh4.json'
const projection =
  'permit_number,issue_date,tax_account,address,type,use_class,work_type,status,application_date,finaled_date,total_fee'
const valid = (id) => typeof id === 'string' && /^[A-Z0-9][A-Z0-9-]{2,39}$/.test(id)
function date(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function day(v) {
  return typeof v === 'string' &&
    v.endsWith('T00:00:00.000') &&
    date(v.slice(0, 10)) &&
    v.length === 23
    ? v.slice(0, 10)
    : null
}
function query(id, issued) {
  return {
    permit_number: [id],
    issue_date: [issued + 'T00:00:00.000'],
    $select: [projection],
    $limit: ['2'],
  }
}
function matches(rows, id, issued) {
  return (
    valid(id) &&
    date(issued) &&
    Array.isArray(rows) &&
    rows.length === 1 &&
    rows[0]?.permit_number === id &&
    day(rows[0].issue_date) === issued &&
    Object.entries(rows[0]).every(
      ([k, v]) => projection.split(',').includes(k) && typeof v === 'string',
    )
  )
}
const clean = (v) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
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
    !/^(Ave|St|Rd|Ct|Blvd|Ln|Dr|Pl|Cir|Pkwy|Ter|Sq|Hwy|Cres|Trl|Pt|Cv|Xing|Walk|Way|Loop|Run|Park|Mews|Row|Plz|Path|Cmn|Lndg|Ext)$/.test(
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
    county_name: 'Norfolk city',
  }
}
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
    !valid(id)
  )
    return reject('INVALID_PERMIT_CAPTURE')
  if (!input.capture_documents?.permit) return block('EMBED_CAPTURES_REQUIRED')
  const raw = ctx.readCaptureBytes('permit').toString()
  let rows
  try {
    rows = JSON.parse(raw)
  } catch {
    return reject('INVALID_JSON')
  }
  if ([429, 502, 503, 504].includes(rows?.error?.code)) return ctx.retry('OPEN_DATA_UNAVAILABLE')
  const p = rows?.[0],
    issued = day(p?.issue_date)
  if (!matches(rows, id, issued)) return reject('INVALID_PERMIT_ROWS')
  const q = req.multiValueQueryString,
    expected = query(id, issued)
  if (
    !q ||
    Object.keys(q).length !== 4 ||
    !Object.keys(expected).every((k) => JSON.stringify(q[k]) === JSON.stringify(expected[k])) ||
    Object.keys(req).sort().join() !== 'method,multiValueQueryString,url'
  )
    return reject('INVALID_PERMIT_QUERY')
  const source =
    url +
    '?' +
    Object.entries(q)
      .map(([k, [v]]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&')
  if (source !== archive.sourceUrl) return reject('SOURCE_URL_CONFLICT')
  const number = p.tax_account
  if (!/^\d{8}$/.test(number || '') || number === '00000000') return reject('INVALID_TAX_ACCOUNT')
  const line = clean(p.address),
    unit = / (?:#\s*|(?:SUITE|UNIT|STE|APT) #?)([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const house = words.shift(),
    pre = direction.test(words[0]) ? words.shift() : '',
    post = direction.test(words[words.length - 1]) ? words.pop() : '',
    type = words.pop() || ''
  // No city or postal fields on the permit. Preserve these differences.
  const site = address(house, pre, words.join(' '), type, post, unit?.[1], null, null, null)
  if (!site) return reject('INVALID_PERMIT_ADDRESS')
  const applied = day(p.application_date),
    closed = day(p.finaled_date),
    today = new Date().toISOString().slice(0, 10)
  if (
    issued > today ||
    (p.application_date && (!applied || applied > issued)) ||
    (p.finaled_date && (!closed || closed < issued || closed > today || p.status !== 'Finaled'))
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
  if (!p.type?.trim()) return reject('MISSING_PERMIT_TYPE')
  if (!Object.hasOwn(kinds, p.type)) return skip('UNSUPPORTED_PERMIT_TYPE')
  let kind = kinds[p.type]
  const work = clean(p.work_type)
  const actions = {
    NEW: 'New',
    REPLACEMENT: 'Replacement',
    REPAIR: 'Repair',
    ALTERATION: 'Alteration',
    ADDITION: 'Addition',
    'MINOR ADDITION': 'Addition',
    'MAJOR ADDITION': 'Addition',
    REMOVAL: 'Remove',
  }
  const action = Object.hasOwn(actions, work) ? actions[work] : null
  if (p.type === 'Building') {
    if (action === 'Addition') kind = 'BuildingAddition'
    if (action === 'New' && ['Residential', 'Commercial'].includes(p.use_class))
      kind = p.use_class + 'Construction'
  }
  const status =
    p.status === 'Finaled'
      ? 'Completed'
      : p.status === 'Issued'
        ? 'Permitted'
        : ['Withdrawn', 'Cancelled', 'Revoked'].includes(p.status)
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
  if (p.total_fee != null) {
    if (
      !/^\d+(?:\.\d{1,2})?$/.test(p.total_fee) ||
      Number(p.total_fee) > Number.MAX_SAFE_INTEGER / 100
    )
      return reject('INVALID_FEE')
    result.fee = Number(p.total_fee)
  }
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + type + '_' + from + '_' + to, type, from, to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  for (const [k, field] of Object.entries({
    permit_number: 'permit_number',
    issue_date: 'permit_issue_date',
    type: 'improvement_type',
    work_type: 'improvement_action',
    status: 'improvement_status',
    total_fee: 'fee',
    application_date: 'application_received_date',
    finaled_date: 'permit_close_date',
  }))
    if (result[field] != null) ctx.map('permit', [0, k], { entity: 'property_improvement', field })
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
  ])
    if (site[field]) ctx.map('permit', [0, 'address'], { entity: 'normalized_address', field })
  ctx.map('permit', [0, 'tax_account'], { entity: 'parcel', field: 'parcel_identifier' })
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
    name: 'Norfolk permit ' + id,
    document_type: 'BuildingPermit',
    original_url: source,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  await emit('parcel', { parcel_identifier: number })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
}
