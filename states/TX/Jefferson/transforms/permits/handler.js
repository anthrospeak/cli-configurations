// Jefferson Central Appraisal District, Esri item 6b614eb80b8a44239c301e6d9ad34f1e.
// This export has one building permit slot per parcel. Dates use the service's UTC reference.
const url =
  'https://services.arcgis.com/ZXAF35aJr7XcgDMv/arcgis/rest/services/JCAD_Parcels/FeatureServer/1/query'
const selection = 'PACS_Bldg_Permit_ID,Prop_ID,bldg_permit_issue_dt'
const fields =
  selection +
  ',Parcel_No,bldg_permit_num,situs,situs_street_prefx,situs_street,situs_street_sufix,situs_city,situs_state,situs_zip'
const day = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  v > '1900-01-01' &&
  v < '9999-12-31' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const digits = (x) => typeof x === 'string' && /^[1-9]\d{0,9}$/.test(x)
function selector(r) {
  return (
    Object.keys(r ?? {})
      .sort()
      .join() === 'issued,parcel,permit' &&
    digits(r.permit) &&
    digits(r.parcel) &&
    day(r.issued)
  )
}
function windowFor(from, to) {
  return (
    "bldg_permit_issue_dt >= DATE '" +
    from +
    "' AND bldg_permit_issue_dt < DATE '" +
    iso(Date.parse(to) + 86400000) +
    "'"
  )
}
function query(r) {
  return {
    where: [
      'PACS_Bldg_Permit_ID = ' +
        r.permit +
        ' AND Prop_ID = ' +
        r.parcel +
        ' AND ' +
        windowFor(r.issued, r.issued),
    ],
    outFields: [fields],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function row(a) {
  if (
    !Number.isSafeInteger(a?.PACS_Bldg_Permit_ID) ||
    !Number.isSafeInteger(a.Prop_ID) ||
    !Number.isSafeInteger(a.bldg_permit_issue_dt) ||
    Math.abs(a.bldg_permit_issue_dt) > 8640000000000000
  )
    return null
  return {
    permit: String(a.PACS_Bldg_Permit_ID),
    parcel: String(a.Prop_ID),
    issued: iso(a.bldg_permit_issue_dt),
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
  const a = d.features[0]?.attributes,
    v = row(a)
  if (
    !v ||
    v.permit !== r.permit ||
    v.parcel !== r.parcel ||
    v.issued !== r.issued ||
    Object.keys(a).length !== fields.split(',').length ||
    !fields.split(',').every((k) => Object.hasOwn(a, k)) ||
    (a.Parcel_No != null && a.Parcel_No !== r.parcel.padStart(9, '0'))
  )
    return null
  return a
}
class InvalidEvidence extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
function text(v) {
  if (v != null && typeof v !== 'string') throw new InvalidEvidence('INVALID_TEXT_FIELD')
  return (v ?? '').trim().replace(/\s+/g, ' ')
}
const upper = (v) => text(v).toUpperCase()
function address(p) {
  const number = upper(p.situs),
    city = upper(p.situs_city),
    zip = text(p.situs_zip)
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5}/.test(number) ||
    !/^[A-Z][A-Z .'-]+$/.test(city) ||
    /^(?:NONE|N A|NA|TBD|UNKNOWN|UNASSIGNED|NULL|CITY|NO CITY|UNK|NOT AVAILABLE|REDACTED|X+)$/.test(
      city,
    ) ||
    (zip && !/^7\d{4}(?:-?\d{4})?$/.test(zip)) ||
    upper(p.situs_state) !== 'TX'
  )
    throw new InvalidEvidence('INVALID_SITUS')

  // Separate explicit direction, route and unit tokens from the CAD street fields.
  const dir = /^(?:[NS][EW]?|[EW])$/
  const suffix =
    /^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|PT|BND|PATH|RUN|WALK|PASS|XING)$/
  const parts = [upper(p.situs_street), upper(p.situs_street_sufix)].filter(Boolean).join(' ')
  const match = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(parts)
  // A trailing unit marker in the street cannot consume the separate street suffix.
  if (match && text(p.situs_street_sufix) && match.index < upper(p.situs_street).length)
    throw new InvalidEvidence('AMBIGUOUS_STREET')
  const unit = match?.[1] ?? null
  const words = (match ? parts.slice(0, match.index) : parts).split(' ')
  let pre = upper(p.situs_street_prefx)
  if (dir.test(words[0]) && !pre) pre = words.shift()
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const aliases = {
    ROAD: 'RD',
    STREET: 'ST',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
    CIRCLE: 'CIR',
    HIGHWAY: 'HWY',
  }
  const ending = words.at(-1)
  let type = null
  if (words.length > 1 && (suffix.test(ending) || Object.hasOwn(aliases, ending))) {
    words.pop()
    type = aliases[ending] ?? ending
  }
  const street = words.join(' ')
  const route =
    /^(?:SH|FM|RM|US HWY|HWY|CR|COUNTY ROAD|STATE HIGHWAY|BUSINESS SH) (\d+[A-Z]?)$/.exec(street)
  const bad =
    /\b(?:APT|UNIT|SUITE|STE|LOT|BLDG|BOX|UNNAMED|VACANT|UNDEVELOPED|TBD|TBA|PENDING|UNKNOWN|UNASSIGNED|NONE|NA|N A|NULL|NOT AVAILABLE|MISSING|MULTIPLE|VARIOUS|NO NAME|NO SITUS|NOT ASSIGNED|NOT APPLICABLE|UNLOCATED|UNDETERMINED|UNLISTED|NO SITE|NO STREET|NOT PROVIDED|UNAVAILABLE|ADDRESS|REDACTED|CONFIDENTIAL|TEST|UNK|UNDEFINED|NONAME)\b|^X+$/
  if (
    !text(p.situs_street) ||
    (pre && !dir.test(pre)) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    /^\d+ /.test(street) ||
    words.some((w) => dir.test(w) || /^(?:AND|OR|AT)$/.test(w)) ||
    suffix.test(words.at(-1)) ||
    Object.hasOwn(aliases, words.at(-1)) ||
    bad.test(street.replaceAll('.', '')) ||
    (unit && (bad.test(unit) || /^0+$/.test(unit))) ||
    (text(p.situs_street_sufix) && !type && !match && !post)
  )
    throw new InvalidEvidence('AMBIGUOUS_STREET')
  const site = {
    country_code: 'US',
    state_code: 'TX',
    county_name: 'Jefferson',
    city_name: city,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(5).replace('-', '') || null,
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: route?.[1] ?? null,
  }
  return site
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

  const m =
    /^PACS_Bldg_Permit_ID = (\d+) AND Prop_ID = (\d+) AND bldg_permit_issue_dt >= DATE '([^']+)' AND bldg_permit_issue_dt < DATE '[^']+'$/.exec(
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
  if (
    typeof r.bldg_permit_num !== 'string' ||
    !/^[A-Z0-9][A-Z0-9./-]{0,49}$/i.test(r.bldg_permit_num.trim()) ||
    !/[1-9]/.test(r.bldg_permit_num)
  )
    return ctx.reject('INVALID_PERMIT_NUMBER')
  let site
  try {
    site = address(r)
  } catch (e) {
    if (e instanceof InvalidEvidence) return ctx.reject(e.code)
    throw e
  }
  // The CAD discloses issuance, not current status or a reliable work-code dictionary.
  const improvement = {
    permit_number: r.bldg_permit_num.trim(),
    permit_issue_date: row.issued,
    completion_date: null,
    contractor_type: null,
    improvement_type: null,
    improvement_status: null,
  }
  function trace(key, entity, field) {
    ctx.map('permit', ['features', 0, 'attributes', key], { entity, field })
  }
  trace('bldg_permit_num', 'property_improvement', 'permit_number')
  trace('bldg_permit_issue_dt', 'property_improvement', 'permit_issue_date')
  for (const [f, k] of Object.entries({
    street_number: 'situs',
    street_pre_directional_text: 'situs_street_prefx',
    street_name: 'situs_street',
    street_suffix_type: 'situs_street_sufix',
    street_post_directional_text: 'situs_street',
    route_number: 'situs_street',
    unit_identifier: 'situs_street',
    city_name: 'situs_city',
    state_code: 'situs_state',
    postal_code: 'situs_zip',
    plus_four_postal_code: 'situs_zip',
  })) {
    if (site[f]) trace(r[k]?.trim() ? k : 'situs_street', 'normalized_address', f)
  }
  const link = (type, from, to) => ctx.writeRelationship({ name: type, type, from, to })
  await ctx.writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  for (const [k, v] of Object.entries({
    normalized_address: site,
    property_improvement: improvement,
    file: {
      name: 'Jefferson Central Appraisal District building permit snapshot via Esri ArcGIS',
      original_url: href,
      file_format: null,
    },
  })) {
    await ctx.writeJson(k, v)
    await link(k + '_has_source_http_request', k, 'source_http_request')
  }
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')

  if (r.Parcel_No) {
    trace('Parcel_No', 'parcel', 'parcel_identifier')
    await ctx.writeJson('parcel', { parcel_identifier: r.Parcel_No })
    await link('parcel_has_source_http_request', 'parcel', 'source_http_request')
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
}
