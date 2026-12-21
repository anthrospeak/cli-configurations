// Hanover County GIS via Esri. Snapshot of single-family permits, no current status.
const url =
  'https://services2.arcgis.com/sKZWgJlU6SekCzQV/arcgis/rest/services/Single_Family_Permits_2019_to_Present/FeatureServer/0/query'
const selection = 'Permit_Number,GPIN_1,Issue_Date'
const fields = selection + ',Address_1'
const day = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  v >= '1900-01-01' &&
  v < '9999-12-31' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
function selector(r) {
  return (
    Object.keys(r ?? {})
      .sort()
      .join() === 'issued,parcel,permit' &&
    typeof r.permit === 'string' &&
    /^BI\d{2}-\d{8}-[A-Z]$/.test(r.permit) &&
    typeof r.parcel === 'string' &&
    /^\d{4}-\d{2}-\d{4}$/.test(r.parcel) &&
    r.parcel !== '0000-00-0000' &&
    day(r.issued)
  )
}
function query(r) {
  return {
    where: [
      "Permit_Number='" +
        r.permit +
        "' AND GPIN_1='" +
        r.parcel +
        "' AND Issue_Date=DATE '" +
        r.issued +
        "'",
    ],
    outFields: [fields],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function row(a) {
  return { permit: a?.Permit_Number, parcel: a?.GPIN_1, issued: a?.Issue_Date }
}
function permit(d, r) {
  if (
    d?.error ||
    d?.exceededTransferLimit ||
    !Array.isArray(d?.features) ||
    d.features.length !== 1
  )
    return null
  const a = d.features[0]?.attributes,
    v = row(a)
  if (
    !selector(v) ||
    v.permit !== r.permit ||
    v.parcel !== r.parcel ||
    v.issued !== r.issued ||
    Object.keys(a).length !== 4 ||
    !Object.hasOwn(a, 'Address_1')
  )
    return null
  return a
}
class Invalid extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
function requireFact(ok, code) {
  if (!ok) throw new Invalid(code)
}
function clean(v) {
  requireFact(v == null || typeof v === 'string', 'INVALID_TEXT_FIELD')
  return (v ?? '').trim().replace(/\s+/g, ' ')
}
const upper = (v) => clean(v).toUpperCase()
function address(line) {
  const unit = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift()
  const dir = /^(?:[NS][EW]?|[EW])$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types = {
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    LANE: 'Ln',
    COURT: 'Ct',
    AVENUE: 'Ave',
    BOULEVARD: 'Blvd',
    TRAIL: 'Trl',
    CIRCLE: 'Cir',
    HIGHWAY: 'Hwy',
    PARKWAY: 'Pkwy',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    CROSSING: 'Xing',
    SQUARE: 'Sq',
    POINT: 'Pt',
    TRACE: 'Trce',
    RIDGE: 'Rdg',
    PIKE: 'Pike',
    WAY: 'Way',
    RUN: 'Run',
    LOOP: 'Loop',
    WALK: 'Walk',
    PATH: 'Path',
    PASS: 'Pass',
    MEWS: 'Mews',
  }
  const end = words.pop()
  const type = types[end] || Object.values(types).find((v) => v.toUpperCase() === end)
  const street = words.join(' ')
  const invalid =
    /\b(?:APT|UNIT|SUITE|STE|LOT|BOX|UNNAMED|TBD|UNKNOWN|UNASSIGNED|NONE|NULL|NO NAME|NO SITUS|NOT ASSIGNED|UNLOCATED|NO STREET|UNAVAILABLE|ADDRESS|REDACTED|TEST|UNK|NONAME)\b/
  requireFact(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^99999/.test(number) &&
      type &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) &&
      /[A-Z]/.test(street) &&
      !invalid.test(street) &&
      !words.some((w) => dir.test(w)) &&
      (!unit || (!invalid.test(unit[1]) && !/^0+$/.test(unit[1]))),
    'INVALID_SITUS',
  )
  // Hanover County, Virginia is the publisher's jurisdiction. Only the parcel layer supplies city and ZIP.
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    state_code: 'VA',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Hanover',
    country_code: 'US',
  }
}
export async function handler(ctx) {
  const meta = ctx.input.captures,
    cap = meta?.captures?.[0],
    req = cap?.request,
    q = req?.multiValueQueryString
  if (
    !Array.isArray(meta?.captures) ||
    meta.captures.length !== 1 ||
    cap?.name !== 'permit' ||
    cap.type !== 'json' ||
    cap.path !== 'captures/permit.json'
  )
    return ctx.reject('INVALID_PERMIT_CAPTURE')
  const doc = ctx.input.capture_documents?.permit
  if (!doc) return ctx.block('EMBED_CAPTURES_REQUIRED')

  const m = /^Permit_Number='([^']+)' AND GPIN_1='([^']+)' AND Issue_Date=DATE '([^']+)'$/.exec(
    q?.where?.[0],
  )
  const row = { permit: m?.[1], parcel: m?.[2], issued: m?.[3] }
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

  if (row.issued > new Date().toISOString().slice(0, 10))
    return ctx.reject('PERMIT_CHRONOLOGY_CONFLICT')
  let site
  try {
    site = address(upper(r.Address_1))
  } catch (e) {
    if (e instanceof Invalid) return ctx.reject(e.code)
    throw e
  }
  const improvement = {
    permit_number: r.Permit_Number,
    permit_issue_date: r.Issue_Date,
    completion_date: null,
    contractor_type: null,
    improvement_type: null,
    improvement_status: null,
  }
  function trace(key, entity, field) {
    ctx.map('permit', ['features', 0, 'attributes', key], { entity, field })
  }
  trace('Permit_Number', 'property_improvement', 'permit_number')
  trace('Issue_Date', 'property_improvement', 'permit_issue_date')
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
  ])
    if (site[field]) trace('Address_1', 'normalized_address', field)
  const link = (type, from, to) => ctx.writeRelationship({ name: type, type, from, to })
  await ctx.writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  for (const [k, v] of Object.entries({
    normalized_address: site,
    property_improvement: improvement,
    file: {
      name: 'Hanover County single-family permits via Esri ArcGIS',
      original_url: href,
      file_format: null,
    },
  })) {
    await ctx.writeJson(k, v)
    await link(k + '_has_source_http_request', k, 'source_http_request')
  }
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')

  if (r.GPIN_1) {
    trace('GPIN_1', 'parcel', 'parcel_identifier')
    await ctx.writeJson('parcel', { parcel_identifier: r.GPIN_1 })
    await link('parcel_has_source_http_request', 'parcel', 'source_http_request')
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
}
