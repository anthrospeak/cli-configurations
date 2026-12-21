// Blount GIS, assessor layer 10c32044f30448429f04e54c1f9c1441. Assessment reference only.
// STATE and ZIP have no verified situs role. Exclude them, all owner/mail fields and prices.
const url =
  'https://services3.arcgis.com/NIOS5f3vobGvnGtD/arcgis/rest/services/BlountParcels/FeatureServer/0/query'
const fields =
  'COUNTY_ID,COUNTY,GISLINK,GISLINK_1,JUR,PARID,PARCELID,TAXYR,ST_NUM,STREET,ADDRESS,PT,IMP,ZONING,CAMADEEDAC,CAMACALCAC,SUBDIV,BLOCK,LOT,BLDGS,STORIES,YRBLT,EFFYRBLT,SFLA,WATERSEWER,ELEC,GAS,LANDVAL,IMPVAL,APPRAISAL,SALEDATE,SALEYEAR,DEEDBKPG,V_SALEDATE,V_SALEYEAR,V_DEEDBKPG'
const valid = (id) =>
  typeof id === 'string' && /^005(?!000)\d{3}[ A-Z] [ A-Z] (?!00000)\d{5}$/.test(id)
const query = (id) => ({
  where: ["GISLINK = '" + id + "'"],
  outFields: [fields],
  returnGeometry: ['false'],
  resultRecordCount: ['2'],
  f: ['json'],
})
function parcel(d, id) {
  if (
    d?.error ||
    d?.exceededTransferLimit ||
    !Array.isArray(d?.features) ||
    d.features.length !== 1
  )
    return null
  const p = d.features[0]?.attributes
  const keys = fields.split(',')
  if (
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    p.COUNTY_ID !== 5 ||
    p.COUNTY !== 'BLOUNT' ||
    p.JUR !== '005' ||
    p.GISLINK !== id ||
    p.GISLINK_1 !== id ||
    p.PARID !== id.slice(3) + ' 000' ||
    !Number.isInteger(p.TAXYR) ||
    p.TAXYR < 1900 ||
    p.TAXYR > new Date().getUTCFullYear() + 1 ||
    p.PARCELID !== '005 ' + p.PARID + ' ' + p.TAXYR
  )
    return null
  return p
}
class InvalidEvidence extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function read(ctx) {
  const { captures, request_identifier, sourceUrl } = ctx.input.captures ?? {}
  if (!Array.isArray(captures) || captures.length !== 1 || captures[0]?.name !== 'cama')
    return { outcome: ctx.reject('INVALID_CAPTURE_SET') }
  const request = captures[0].request
  const q = request?.multiValueQueryString
  const id = /^GISLINK = '([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (!valid(id) || (request_identifier !== undefined && request_identifier !== id))
    return { outcome: ctx.reject('INVALID_GISLINK') }
  const expected = query(id)
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(
        ([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27').replaceAll('%20', '+'),
      )
      .join('&')
  if (
    request?.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url' ||
    (sourceUrl !== undefined && sourceUrl !== href) ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    )
  )
    return { outcome: ctx.reject('INVALID_ASSESSOR_REQUEST') }
  const doc = ctx.input.capture_documents?.cama
  if (!doc) return { outcome: ctx.block('EMBED_CAPTURES_REQUIRED') }
  const raw = ctx.readCaptureBytes('cama').toString()
  let d
  try {
    d = JSON.parse(raw)
  } catch {
    return { outcome: ctx.reject('INVALID_ASSESSOR_JSON') }
  }
  if ([429, 502, 503, 504].includes(d?.error?.code))
    return { outcome: ctx.retry('ASSESSOR_UNAVAILABLE') }
  const p = parcel(d, id)
  if (!p) return { outcome: ctx.reject('INVALID_ASSESSOR_PARCEL') }
  return { p, doc, request, original_url: href }
}
const suffix = {
  DRIVE: 'Dr',
  DR: 'Dr',
  ROAD: 'Rd',
  RD: 'Rd',
  WAY: 'Way',
  STREET: 'St',
  ST: 'St',
  LANE: 'Ln',
  LN: 'Ln',
  COURT: 'Ct',
  CT: 'Ct',
  AVENUE: 'Ave',
  AVE: 'Ave',
  AV: 'Ave',
  BOULEVARD: 'Blvd',
  BLVD: 'Blvd',
  CIRCLE: 'Cir',
  CIR: 'Cir',
  COVE: 'Cv',
  CV: 'Cv',
  HIGHWAY: 'Hwy',
  HWY: 'Hwy',
  PIKE: 'Pike',
  PARKWAY: 'Pkwy',
  PKWY: 'Pkwy',
  TRAIL: 'Trl',
  TRL: 'Trl',
  TERRACE: 'Ter',
  TER: 'Ter',
  PLACE: 'Pl',
  PL: 'Pl',
  PASS: 'Pass',
  LOOP: 'Loop',
  POINT: 'Pt',
  PT: 'Pt',
  TRACE: 'Trce',
  TRCE: 'Trce',
  RUN: 'Run',
  RIDGE: 'Rdg',
  RDG: 'Rdg',
  PATH: 'Path',
  BEND: 'Bnd',
  WALK: 'Walk',
  SQUARE: 'Sq',
  SQ: 'Sq',
  CROSSING: 'Xing',
  XING: 'Xing',
}
const dirs = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  N: 'N',
  S: 'S',
  E: 'E',
  W: 'W',
  NE: 'NE',
  SE: 'SE',
  NW: 'NW',
  SW: 'SW',
}
function address(number, street) {
  const unit = / (?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(street)
  const words = (unit ? street.slice(0, unit.index) : street).split(' ')
  const post = words.length > 2 && dirs[words.at(-1)] ? dirs[words.pop()] : null
  const type = suffix[words.pop()]
  const pre = words.length > 1 && dirs[words[0]] ? dirs[words.shift()] : null
  const name = words.join(' ')
  if (
    !type ||
    /^9{5,}/.test(number) ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BLDG|AND|OR|LOT|BOX|NONE|TBD|UNKNOWN|UNASSIGNED|NULL|VACANT|NO ADDRESS)\b/.test(
      name,
    ) ||
    (type !== 'Hwy' && /\b\d+\b/.test(name)) ||
    /^0+$/.test(unit?.[1]) ||
    (words.length > 1 &&
      words.some((w) => /^(?:ST|RD|DR|AVE|BLVD|CT|LN|HWY|STREET|ROAD|DRIVE|AVENUE)$/.test(w))) ||
    words.some((w) => /^(?:N|S|E|W|NW|NE|SE|SW)$/.test(w))
  )
    throw new InvalidEvidence('UNSUPPORTED_STREET_OR_UNIT')
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    country_code: 'US',
    state_code: 'TN',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function facts(p) {
  const number = clean(p.ST_NUM),
    street = clean(p.STREET)
  if (
    ![p.ADDRESS, p.STREET, p.ST_NUM].every((x) => typeof x === 'string' && !/[\r\n]/.test(x)) ||
    !number ||
    !street ||
    clean(p.ADDRESS) !== street + ' ' + number ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|TBA|UNNAMED|VACANT|NO ADDRESS|NOT ASSIGNED|N\/A|INVALID|TEST|UNDETERMINED|UNADDRESSED|NA|UNDEFINED|NOT AVAILABLE|PLACEHOLDER|TBC|PENDING|UNDEVELOPED|MULTIPLE|VARIOUS|REDACTED)\b/.test(
      street,
    )
  )
    throw new InvalidEvidence('INVALID_SITUS')
  const site = { ...address(number, street), county_name: 'Blount' }
  if (
    ![p.BLOCK, p.LOT, p.ZONING, p.SUBDIV, p.PT, p.IMP, p.WATERSEWER, p.ELEC, p.GAS].every(
      (x) => x == null || (typeof x === 'string' && !/[\r\n]/.test(x)),
    )
  )
    throw new InvalidEvidence('INVALID_PROPERTY_FIELDS')
  const location = {
    block: clean(p.BLOCK) || null,
    lot: clean(p.LOT) || null,
    section: null,
    township: null,
    range: null,
  }
  if (
    ![p.BLDGS, p.YRBLT, p.EFFYRBLT, p.SFLA, p.STORIES].every(
      (v) => v === null || (Number.isSafeInteger(v) && v >= 0),
    )
  )
    throw new InvalidEvidence('INVALID_BUILDING_FACTS')
  const property = {
    parcel_identifier: p.GISLINK,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const usage = {
    '00 RESIDENTIAL': 'Residential',
    '08 COMMERCIAL': 'Commercial',
    '11 AGRICULTURAL': 'Agricultural',
    '09 INDUSTRIAL': 'Industrial',
  }[clean(p.PT)]
  if (usage) property.property_usage_type = usage
  if (clean(p.SUBDIV)) property.subdivision = clean(p.SUBDIV)
  if (clean(p.ZONING)) property.zoning = clean(p.ZONING)
  if (p.BLDGS > 0) property.build_status = 'Improved'
  if (p.BLDGS === 1) {
    if (clean(p.IMP) === '01 SINGLE FAMILY') {
      property.property_type = 'SingleFamily'
      if (p.SFLA > 0) property.livable_floor_area = String(p.SFLA)
    }
    for (const [key, field] of [
      ['YRBLT', 'property_structure_built_year'],
      ['EFFYRBLT', 'property_effective_built_year'],
    ]) {
      if (!p[key]) continue
      if (p[key] < 1700 || p[key] > p.TAXYR) throw new InvalidEvidence('INVALID_BUILD_YEAR')
      property[field] = p[key]
    }
  }
  return { site, location, property }
}
// Improved and vacant slots can repeat one deed. Neither proves price allocation.
function transfers(p) {
  const rows = []
  for (const prefix of ['', 'V_']) {
    const fields = ['SALEDATE', 'SALEYEAR', 'DEEDBKPG'].map((k) => prefix + k)
    if (fields.some((k) => p[k] != null && typeof p[k] !== 'string'))
      throw new InvalidEvidence('INVALID_TRANSFER_FIELDS')
    const [value, year, ref] = fields.map((k) => clean(p[k]))
    if (!value && !year && !ref) continue
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)
    if (!m || year !== m[3] || Number(year) < 1800 || Number(year) > p.TAXYR)
      throw new InvalidEvidence('INVALID_TRANSFER_DATE')
    const date = year + '-' + m[1] + '-' + m[2]
    if (
      date > new Date().toISOString().slice(0, 10) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      ['1899-12-30', '1900-01-01'].includes(date)
    )
      throw new InvalidEvidence('INVALID_TRANSFER_DATE')
    const bk = /^([A-Z0-9]+)\/([A-Z0-9]+)$/.exec(ref)
    if (ref && !bk) throw new InvalidEvidence('INVALID_DEED_REFERENCE')
    const same = rows.find((r) => r.date === date)
    if (same) {
      if (!ref || ref !== same.ref) throw new InvalidEvidence('AMBIGUOUS_TRANSFER')
      same.fields.push(fields)
      continue
    }
    if (ref && rows.some((r) => r.ref === ref)) throw new InvalidEvidence('CONFLICTING_DEED_DATE')
    rows.push({ date, ref, deed: bk ? { book: bk[1], page: bk[2] } : null, fields: [fields] })
  }
  return rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
}
export async function handler(ctx) {
  const evidence = read(ctx)
  if ('outcome' in evidence) return evidence.outcome
  const { p, doc, request, original_url } = evidence
  let site, location, property, history
  try {
    ;({ site, location, property } = facts(p))
    history = transfers(p)
    if (!history.length) return ctx.skip('NO_DATED_TRANSFER')
  } catch (e) {
    if (e instanceof InvalidEvidence) return ctx.reject(e.code)
    throw e
  }
  const trace = (k, entity, field) =>
    ctx.map('cama', ['features', 0, 'attributes', k], { entity, field })
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(type, data, key = type) {
    await ctx.writeJson(key, data)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  trace('GISLINK', 'property', 'parcel_identifier')
  for (const [key, field] of [
    ['PT', 'property_usage_type'],
    ['SUBDIV', 'subdivision'],
    ['ZONING', 'zoning'],
    ['BLDGS', 'build_status'],
    ['YRBLT', 'property_structure_built_year'],
    ['EFFYRBLT', 'property_effective_built_year'],
    ['SFLA', 'livable_floor_area'],
  ])
    if (property[field] != null) trace(key, 'property', field)
  trace(property.property_type === 'LandParcel' ? 'GISLINK' : 'IMP', 'property', 'property_type')
  for (const key of ['block', 'lot']) if (location[key]) trace(key.toUpperCase(), 'location', key)
  for (const [key, value] of Object.entries(site)) {
    if (value === null) continue
    trace(
      key === 'street_number'
        ? 'ST_NUM'
        : ['country_code', 'state_code', 'county_name'].includes(key)
          ? 'COUNTY'
          : 'STREET',
      'normalized_address',
      key,
    )
  }
  await ctx.writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Blount County Property Assessor, parcel appraisal roll',
    original_url,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  for (const [i, row] of history.entries()) {
    const key = 'sales_history_' + (i + 1)
    for (const [date] of row.fields) trace(date, key, 'ownership_transfer_date')
    await emit('sales_history', { ownership_transfer_date: row.date }, key)
    // Sales History permits a single property and file edge. Every dated
    // entity links to this same parcel request, with the newest date as the head.
    if (i === 0) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, 'file')
    }
  }
}
