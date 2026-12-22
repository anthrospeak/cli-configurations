// Village of Waunakee, residential building permit ledger via Esri ArcGIS.
// https://www.arcgis.com/home/item.html?id=930ea0d26f8941ca8d2f9031f780d909
// https://www.esri.com/en-us/legal/terms/web-site-service
const url =
  'https://services7.arcgis.com/ITFBFLQBvUvHAQ7d/arcgis/rest/services/Residential_Permits_Rebuilt/FeatureServer/0/query'
const selection = 'Permit,Parcel_Final,Issue_Date'
const fields =
  selection +
  ',Related_Permits,Permit_Status,Address_Clean,Address_As_Written,Address_Source,Parcel_Source,Data_Reliability,Reliability_Reason,Fee,Is_Replacement,Housing_Type,Occupancy_Date'
const day = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  v >= '2000-01-01' &&
  v < '9999-12-31' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
function selector(r) {
  return (
    Object.keys(r ?? {})
      .sort()
      .join() === 'issued,parcel,permit' &&
    typeof r.permit === 'string' &&
    /^\d{2,4}-\d{1,6}$/.test(r.permit) &&
    typeof r.parcel === 'string' &&
    /^\d{4}-\d{3}-\d{4}-\d$/.test(r.parcel) &&
    r.parcel !== '0000-000-0000-0' &&
    day(r.issued)
  )
}
function query(r) {
  return {
    where: [
      "Permit='" +
        r.permit +
        "' AND Parcel_Final='" +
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
  return { permit: a?.Permit, parcel: a?.Parcel_Final, issued: a?.Issue_Date }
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
    Object.keys(a).sort().join() !== fields.split(',').sort().join()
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
    TR: 'Trl',
    TRAIL: 'Trl',
    BEND: 'Bnd',
    GLEN: 'Gln',
    PASSAGE: 'Psge',
    PLAZA: 'Plz',
    VIEW: 'Vw',
    ROW: 'Row',
    PARK: 'Park',
    COVE: 'Cv',
    GREEN: 'Grn',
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
    /\b(?:APT|UNIT|SUITE|STE|LOT|BOX|BLDG|TRLR|MULTIPLE|VARIOUS|REDACTED|UNAVAILABLE|UNNAMED|TBD|UNKNOWN|UNASSIGNED|NONE|NULL|NO NAME|NO SITUS|NOT ASSIGNED|UNLOCATED|NO STREET|UNAVAILABLE|ADDRESS|REDACTED|TEST|UNK|NONAME)\b/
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
  // Jurisdiction is known from the layer. Never substitute it for the postal city.
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    state_code: 'WI',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Dane',
    country_code: 'US',
  }
}

function inputData(ctx, name, expected) {
  const meta = ctx.input.captures,
    c = meta?.captures?.[0],
    req = c?.request,
    q = req?.multiValueQueryString
  requireFact(
    Array.isArray(meta?.captures) &&
      meta.captures.length === 1 &&
      c?.name === name &&
      c.type === 'json' &&
      c.path === 'captures/' + name + '.json',
    'INVALID_CAPTURE',
  )
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(
        ([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27').replaceAll('%20', '+'),
      )
      .join('&')
  requireFact(
    req?.url === url &&
      req.method === 'GET' &&
      Object.keys(req).sort().join() === 'method,multiValueQueryString,url' &&
      q &&
      Object.keys(q).length === Object.keys(expected).length &&
      Object.entries(expected).every(
        ([k, [v]]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v,
      ) &&
      meta.sourceUrl === href,
    'INVALID_PROVENANCE',
  )
  let data
  try {
    data = JSON.parse(ctx.readCaptureBytes(name).toString())
  } catch {
    throw new Invalid('INVALID_JSON')
  }
  return { data, req, href }
}
async function transform(ctx, name, credit, read) {
  const doc = ctx.input.capture_documents?.[name]
  if (!doc) return ctx.block('EMBED_CAPTURES_REQUIRED')
  let facts
  try {
    facts = read(ctx)
  } catch (e) {
    if (e instanceof Invalid) return ctx.reject(e.code)
    throw e
  }
  if ('outcome' in facts) return facts.outcome
  const { req, href, entities, links, traces } = facts
  for (const [source, entity, field] of traces)
    if (entities[entity]?.[field] != null)
      ctx.map(name, ['features', 0, 'attributes', source], { entity, field })
  const link = (type, from, to) => ctx.writeRelationship({ name: type, type, from, to })
  await ctx.writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  entities.file = { name: credit, original_url: href, file_format: null }
  for (const [key, value] of Object.entries(entities)) {
    await ctx.writeJson(key, value)
    await link(key + '_has_source_http_request', key, 'source_http_request')
  }
  for (const [rel, from, to] of links) await link(rel, from, to)
}

function readPermit(ctx) {
  const meta = ctx.input.captures
  const m = /^Permit='([^']+)' AND Parcel_Final='([^']+)' AND Issue_Date=DATE '([^']+)'$/.exec(
    meta?.captures?.[0]?.request?.multiValueQueryString?.where?.[0],
  )
  const key = { permit: m?.[1], parcel: m?.[2], issued: m?.[3] }
  requireFact(selector(key) && meta.request_identifier == null, 'INVALID_PERMIT_REQUEST')
  const { data, req, href } = inputData(ctx, 'permit', query(key))
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return { outcome: ctx.retry('GIS_UNAVAILABLE') }
  const a = permit(data, key)
  requireFact(a, 'PERMIT_CONFLICT')
  const today = new Date().toISOString().slice(0, 10)
  requireFact(
    a.Issue_Date <= today &&
      (!a.Occupancy_Date ||
        (day(a.Occupancy_Date) && a.Occupancy_Date >= a.Issue_Date && a.Occupancy_Date <= today)),
    'INVALID_CHRONOLOGY',
  )
  if (
    a.Data_Reliability !== 'Reliable' ||
    clean(a.Reliability_Reason) ||
    a.Address_Source !== 'Ledger' ||
    a.Parcel_Source !== 'Ledger' ||
    clean(a.Related_Permits)
  )
    return { outcome: ctx.skip('UNCERTAIN_LEDGER_ENTRY') }
  if (a.Permit_Status !== 'Issued') return { outcome: ctx.skip('NOT_ISSUED') }
  const year = a.Permit.split('-')[0]
  requireFact(a.Issue_Date.slice(0, 4).endsWith(year), 'ISSUE_YEAR_CONFLICT')
  if (!['Single-Family', 'Two-Family', 'Multi-Family'].includes(a.Housing_Type))
    return { outcome: ctx.skip('UNVERIFIED_HOUSING_TYPE') }
  const line = upper(a.Address_Clean),
    site = address(line)
  const written = upper(a.Address_As_Written).replaceAll('.', '')
  // The village sometimes supplies a final suffix only in its cleaned field.
  // Allow the exact unsuffixed line only when no unit or postdirection is lost.
  const stem = [site.street_number, site.street_pre_directional_text, site.street_name]
    .filter(Boolean)
    .join(' ')
  const omittedSuffix =
    !site.unit_identifier && !site.street_post_directional_text && written === stem
  requireFact(
    omittedSuffix || JSON.stringify(site) === JSON.stringify(address(written)),
    'SITE_CONFLICT',
  )
  const improvement = {
    permit_number: a.Permit,
    permit_issue_date: a.Issue_Date,
    completion_date: null,
    contractor_type: null,
    improvement_type: 'ResidentialConstruction',
    improvement_status: 'Permitted',
  }
  const traces = [
    ['Housing_Type', 'property_improvement', 'improvement_type'],
    ['Permit', 'property_improvement', 'permit_number'],
    ['Issue_Date', 'property_improvement', 'permit_issue_date'],
    ['Permit_Status', 'property_improvement', 'improvement_status'],
    ['Parcel_Final', 'parcel', 'parcel_identifier'],
  ]
  if (a.Fee != null) {
    requireFact(
      Number.isFinite(a.Fee) && a.Fee >= 0 && Math.round(a.Fee * 100) / 100 === a.Fee,
      'INVALID_FEE',
    )
    improvement.fee = a.Fee
    traces.push(['Fee', 'property_improvement', 'fee'])
  }
  if (a.Is_Replacement === 'Yes' || a.Is_Replacement === 'No') {
    improvement.improvement_action = a.Is_Replacement === 'Yes' ? 'Replacement' : 'New'
    traces.push(['Is_Replacement', 'property_improvement', 'improvement_action'])
  }
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
  ])
    traces.push(['Address_Clean', 'normalized_address', field])
  return {
    req,
    href,
    traces,
    entities: {
      normalized_address: site,
      parcel: { parcel_identifier: a.Parcel_Final },
      property_improvement: improvement,
    },
    links: [
      ['property_improvement_has_address', 'property_improvement', 'normalized_address'],
      ['property_improvement_has_file', 'property_improvement', 'file'],
      ['parcel_has_property_improvement', 'parcel', 'property_improvement'],
    ],
  }
}
export async function handler(ctx) {
  return transform(
    ctx,
    'permit',
    'Village of Waunakee residential building permits via Esri ArcGIS',
    readPermit,
  )
}
