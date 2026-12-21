// Wisconsin State Cartographer's Office / DOA-WLIP V12 via Esri ArcGIS.
// https://www.sco.wisc.edu/parcels/data/ • https://www.esri.com/en-us/legal/terms/web-site-service
const url =
  'https://services3.arcgis.com/n6uYoouQZW75n5WI/arcgis/rest/services/Wisconsin_Statewide_Parcels_DB/FeatureServer/0/query'
const fields =
  'CONAME,PARCELFIPS,STATE,STATEID,PARCELID,SITEADRESS,SITEADRESS_STAND,ADDNUMPREFIX,ADDNUM,ADDNUMSUFFIX,PREFIX,STREETNAME,STREETTYPE,SUFFIX,UNITTYPE,UNITID,PLACENAME,ZIPCODE,ZIP4,LONGITUDE,LATITUDE,DEEDACRES,PROPCLASS,TAXROLLYEAR,LNDVALUE,IMPVALUE,CNTASSDVALUE,ESTFMKVALUE,NETPRPTA,GRSPRPTA'
const valid = (id) => typeof id === 'string' && /^\d{10}$/.test(id) && id !== '0000000000'
function query(id) {
  return {
    where: ["CONAME='MILWAUKEE' AND PARCELID='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null
  const a = data.features[0]?.attributes
  if (
    a?.PARCELID !== id ||
    a.STATEID !== '079' + id ||
    a.STATE !== 'WI' ||
    a.CONAME !== 'MILWAUKEE' ||
    a.PARCELFIPS !== '079' ||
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
  let number = words.shift().replace(/^(\d+)-([A-Z])$/, '$1$2')
  if (/^[A-Z]$/.test(words[0]) && /^(?:[NS][EW]?|[EW])$/.test(words[1])) number += words.shift()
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
  // Milwaukee County, Wisconsin is the publisher's jurisdiction. Only the parcel layer supplies municipality and ZIP.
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
    county_name: 'Milwaukee',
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

const credit = 'Wisconsin State Cartographer’s Office and DOA-WLIP, V12 parcels via Esri ArcGIS'
function readRoll(ctx, extend) {
  const meta = ctx.input.captures
  const id = /^CONAME='MILWAUKEE' AND PARCELID='(\d{10})'$/.exec(
    meta?.captures?.[0]?.request?.multiValueQueryString?.where?.[0],
  )?.[1]
  requireFact(
    valid(id) &&
      (meta.request_identifier == null || meta.request_identifier === id) &&
      (ctx.input.parcel?.parcel_identifier == null || ctx.input.parcel.parcel_identifier === id),
    'INVALID_PARCEL_REQUEST',
  )
  const { data, req, href } = inputData(ctx, 'parcel', query(id))
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return { outcome: ctx.retry('GIS_UNAVAILABLE') }
  const a = parcel(data, id)
  requireFact(a, 'PARCEL_CONFLICT')
  if (!clean(a.SITEADRESS) && !clean(a.SITEADRESS_STAND)) return { outcome: ctx.skip('NO_SITUS') }
  const line = upper(a.SITEADRESS)
  const site = address(line)
  const std = upper(a.SITEADRESS_STAND)
  if (std) requireFact(JSON.stringify(site) === JSON.stringify(address(std)), 'SITE_CONFLICT')
  const num = upper(a.ADDNUM) + upper(a.ADDNUMSUFFIX)
  requireFact(
    !clean(a.ADDNUMPREFIX) &&
      num === site.street_number &&
      upper(a.STREETNAME) === site.street_name &&
      (upper(a.UNITID) || null) === site.unit_identifier &&
      (!clean(a.UNITTYPE) || site.unit_identifier),
    'SITE_CONFLICT',
  )
  const parts = [num, a.PREFIX, a.STREETNAME, a.STREETTYPE, a.SUFFIX]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  requireFact(
    JSON.stringify(address(parts)) === JSON.stringify({ ...site, unit_identifier: null }),
    'STREET_CONFLICT',
  )
  const zip = clean(a.ZIPCODE),
    plus = clean(a.ZIP4),
    place = upper(a.PLACENAME)
  requireFact(
    (!zip || /^53\d{3}$/.test(zip)) && (!plus || (zip && /^\d{4}$/.test(plus))),
    'ZIP_CONFLICT',
  )
  site.postal_code = zip || null
  site.plus_four_postal_code = plus || null
  // PLACENAME describes the assessing municipality, not a postal city.
  if (
    /^(CITY|VILLAGE|TOWN) OF [A-Z][A-Z .'-]+$/.test(place) &&
    !/(UNKNOWN|UNASSIGNED|NONE|NULL)$/.test(place)
  )
    site.municipality_name = place
  requireFact(
    Number.isFinite(a.LATITUDE) &&
      a.LATITUDE > 42.8 &&
      a.LATITUDE < 43.3 &&
      Number.isFinite(a.LONGITUDE) &&
      a.LONGITUDE > -88.25 &&
      a.LONGITUDE < -87.7,
    'INVALID_LOCATION',
  )
  const location = {
    latitude: a.LATITUDE,
    longitude: a.LONGITUDE,
    township: null,
    range: null,
    section: null,
    lot: null,
    block: null,
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const entities = { property, normalized_address: site, location }
  const traces = [
    ['PARCELID', 'property', 'parcel_identifier'],
    ['LONGITUDE', 'location', 'longitude'],
    ['LATITUDE', 'location', 'latitude'],
  ]
  for (const [k, v] of Object.entries({
    ADDNUM: 'street_number',
    ADDNUMSUFFIX: 'street_number',
    PREFIX: 'street_pre_directional_text',
    STREETNAME: 'street_name',
    STREETTYPE: 'street_suffix_type',
    SUFFIX: 'street_post_directional_text',
    UNITID: 'unit_identifier',
    PLACENAME: 'municipality_name',
    ZIPCODE: 'postal_code',
    ZIP4: 'plus_four_postal_code',
    STATE: 'state_code',
    CONAME: 'county_name',
  }))
    if (a[k]) traces.push([k, 'normalized_address', v])
  const links = [
    ['property_has_address', 'property', 'normalized_address'],
    ['property_has_location', 'property', 'location'],
    ['property_has_file', 'property', 'file'],
  ]
  const result = { req, href, entities, traces, links }
  return extend(a, result, ctx)
}

function county(a, result) {
  const { entities, links, traces } = result
  entities.geometry = { latitude: a.LATITUDE, longitude: a.LONGITUDE }
  links.push(['normalized_address_has_geometry', 'normalized_address', 'geometry'])
  traces.push(['LATITUDE', 'geometry', 'latitude'], ['LONGITUDE', 'geometry', 'longitude'])
  entities.parcel = { parcel_identifier: a.PARCELID }
  links.push(['property_has_parcel', 'property', 'parcel'])
  traces.push(['PARCELID', 'parcel', 'parcel_identifier'])
  // Exact single Wisconsin tax classes only. Class 3 denotes manufacturing.
  const classes = { 1: 'Residential', 2: 'Commercial', 4: 'Agricultural' }
  if (Object.hasOwn(classes, clean(a.PROPCLASS))) {
    entities.property.property_usage_type = classes[clean(a.PROPCLASS)]
    traces.push(['PROPCLASS', 'property', 'property_usage_type'])
  }
  const acres = a.DEEDACRES
  requireFact(
    acres == null ||
      (Number.isFinite(acres) && acres >= 0 && Number.isSafeInteger(Math.round(acres * 43560))),
    'INVALID_ACRES',
  )
  if (acres > 0 && Math.round(acres * 43560) > 0) {
    entities.lot = {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: null,
      lot_length_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    links.push(['property_has_lot', 'property', 'lot'])
    for (const key of ['lot_type', 'lot_area_sqft', 'lot_size_acre'])
      traces.push(['DEEDACRES', 'lot', key])
  }
  return result
}
export async function handler(ctx) {
  return transform(ctx, 'parcel', credit, (c) => readRoll(c, county))
}
