// Washington County LIR, UGRC SGID via Esri ArcGIS, item 3685a5539be649079d6d4d3f229972c4.
// https://gis.utah.gov/documentation/policy/license/ — CC BY 4.0. Site and tax roll fields only.
const url =
  'https://services1.arcgis.com/99lidPhWCzftIe9K/ArcGIS/rest/services/Parcels_Washington_LIR/FeatureServer/0/query'
const fields =
  'COUNTY_NAME,COUNTY_ID,PARCEL_ID,PARCEL_ADD,PARCEL_CITY,PARCEL_ACRES,PROP_CLASS,HOUSE_CNT,SUBDIV_NAME,BUILT_YR,EFFBUILT_YR,CURRENT_ASOF,TOTAL_MKT_VALUE,LAND_MKT_VALUE'
const valid = (id) =>
  typeof id === 'string' && /^[A-Za-z0-9 ._:/#&+,-]{1,50}$/.test(id) && /[1-9]/.test(id)
const query = (id) => ({
  where: ["PARCEL_ID = '" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
})
// Some APNs resolve to several polygons or classes. Do not select or merge them.
function parcel(data, id) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null
  const p = data.features[0]?.attributes
  const keys = fields.split(',')
  if (
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    p.PARCEL_ID !== id ||
    p.COUNTY_NAME !== 'Washington County' ||
    p.COUNTY_ID !== '27'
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
function text(v) {
  if (v != null && typeof v !== 'string') throw new InvalidEvidence('INVALID_TEXT_FIELD')
  return (v ?? '').trim().replace(/\s+/g, ' ')
}
const upper = (v) => text(v).toUpperCase()
function read(ctx) {
  const { captures, request_identifier, sourceUrl } = ctx.input.captures ?? {}
  if (
    !Array.isArray(captures) ||
    captures.length !== 1 ||
    captures[0]?.name !== 'parcel' ||
    captures[0].path !== 'captures/parcel.json' ||
    captures[0].type !== 'json'
  )
    return { outcome: ctx.reject('INVALID_CAPTURE_SET') }
  const request = captures[0].request
  const q = request?.multiValueQueryString
  const id = /^PARCEL_ID = '([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    !valid(id) ||
    (ctx.input.parcel?.parcel_identifier != null && ctx.input.parcel.parcel_identifier !== id) ||
    (request_identifier != null && request_identifier !== id)
  )
    return { outcome: ctx.reject('INVALID_PARCEL_SELECTOR') }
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
    sourceUrl !== href ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    )
  )
    return { outcome: ctx.reject('INVALID_ASSESSOR_REQUEST') }
  const doc = ctx.input.capture_documents?.parcel
  if (!doc) return { outcome: ctx.block('EMBED_CAPTURES_REQUIRED') }
  const raw = ctx.readCaptureBytes('parcel').toString()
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
  return { p, id, data: d, doc, request, original_url: href }
}
const missing =
  /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|TBD|NOT AVAILABLE|REDACTED|VARIOUS|MULTIPLE|VACANT|MISSING|NO ADDRESS|NO CITY|NO NAME|NO SITE|CONFIDENTIAL|UNAVAILABLE|UNDEFINED|NOT ASSIGNED|TEST|PENDING|UNLOCATED|UNDETERMINED|NOT APPLICABLE|NOT PROVIDED|UNDEVELOPED|UNLISTED|NO SITUS|NONAME|TBA|N A|NA)\b|^X+$/
function address(p) {
  const raw = upper(p.PARCEL_ADD)
  const city = upper(p.PARCEL_CITY).replaceAll('.', '')
  const match = /^([1-9]\d{0,5}[A-Z]?) (.+)$/.exec(raw)
  if (
    !match ||
    /^9{5}/.test(match[1]) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    missing.test(city) ||
    missing.test(raw.replaceAll('.', ''))
  )
    throw new InvalidEvidence('INVALID_SITUS')
  const unitMatch = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(match[2])
  const unit = unitMatch?.[1] ?? null
  const words = (unitMatch ? match[2].slice(0, unitMatch.index) : match[2]).split(' ')
  const dir = /^(?:[NS][EW]?|[EW])$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffix =
    /^(?:ST|AVE|BLVD|DR|RD|CIR|CT|CV|TER|TRL|PL|LN|LOOP|WAY|PKWY|HWY|PT|PATH|RUN|BND|PASS|XING)$/
  const aliases = {
    STREET: 'ST',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    DRIVE: 'DR',
    ROAD: 'RD',
    CIRCLE: 'CIR',
    COURT: 'CT',
    LANE: 'LN',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
  }
  const last = words.at(-1)
  let type = null
  if (words.length > 1 && (suffix.test(last) || Object.hasOwn(aliases, last))) {
    words.pop()
    type = aliases[last] ?? last
  }
  const street = words.join(' ')
  // In Utah grid addresses, the final direction belongs to the numbered street.
  const grid = /^\d{1,5}$/.test(street) && post && !type
  const route = /^(?:US HWY|HWY|SR|STATE ROUTE|STATE HIGHWAY) (\d+[A-Z]?)$/.exec(street)
  if (
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    (!grid && !/[A-Z]/.test(street)) ||
    (!route && /(^| )\d+( |$)/.test(street) && !grid) ||
    missing.test(street.replaceAll('.', '')) ||
    suffix.test(street) ||
    Object.hasOwn(aliases, street) ||
    words.some((w) => dir.test(w.replaceAll('.', ''))) ||
    /\b(?:APT|UNIT|STE|SUITE|BLDG|LOT|BOX|AND|OR|AT|ADDRESS|TRAILER|SPACE|PMB)\b/.test(
      street.replaceAll('.', ''),
    ) ||
    (unit && (/^0+$/.test(unit) || missing.test(unit)))
  )
    throw new InvalidEvidence('AMBIGUOUS_STREET')
  return {
    country_code: 'US',
    state_code: 'UT',
    county_name: 'Washington',
    city_name: city,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: match[1],
    street_pre_directional_text: pre,
    street_name: street,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: route?.[1] ?? null,
  }
}
function facts(p, data, id) {
  const site = address(p)
  const asOf = p.CURRENT_ASOF
  if (asOf !== null && (!Number.isSafeInteger(asOf) || asOf <= 0 || asOf > 8640000000000000))
    throw new InvalidEvidence('INVALID_SNAPSHOT_DATE')
  const snapshot = asOf === null ? '' : ' as of ' + new Date(asOf).toISOString().slice(0, 10)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const subdivision = text(p.SUBDIV_NAME)
  if (
    subdivision &&
    !missing.test(subdivision.toUpperCase()) &&
    !/^(?:-+|N\/A|0+)$/i.test(subdivision)
  )
    property.subdivision = subdivision
  const use = text(p.PROP_CLASS)
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(use))
    property.property_usage_type = use
  const units = text(p.HOUSE_CNT)
  if (/^[1-9]\d{0,5}$/.test(units)) property.number_of_units = Number(units)
  for (const [k, f] of [
    ['BUILT_YR', 'property_structure_built_year'],
    ['EFFBUILT_YR', 'property_effective_built_year'],
  ]) {
    const year = p[k]
    if (year === null || year === 0) continue
    if (!Number.isInteger(year) || year < 1700 || year > new Date().getUTCFullYear() + 1)
      throw new InvalidEvidence('INVALID_BUILD_YEAR')
    property[f] = year
  }
  const pt = data.features[0].centroid
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !point(pt?.x, pt?.y)
  )
    throw new InvalidEvidence('INVALID_LOCATION')
  const location = {
    latitude: pt.y,
    longitude: pt.x,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  }
  return { site, property, location, snapshot }
}
function point(x, y) {
  return (
    Number.isFinite(x) && Number.isFinite(y) && x > -114.2 && x < -112.8 && y > 36.95 && y < 37.7
  )
}
// UGRC defines CURRENT_ASOF as parcel currency. It does not identify the assessment year.
function appraisal(p) {
  const total = p.TOTAL_MKT_VALUE,
    land = p.LAND_MKT_VALUE
  if (
    [total, land].some(
      (v) => v !== null && (!Number.isFinite(v) || v < 0 || v > Number.MAX_SAFE_INTEGER),
    ) ||
    (total !== null && land !== null && land > total)
  )
    throw new InvalidEvidence('INVALID_MARKET_VALUES')
  if (!total) return null
  const tax = {
    tax_year: null,
    property_market_value_amount: total,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (land > 0) tax.property_land_amount = land
  return tax
}
function boundary(feature, acres) {
  const rings = feature.geometry?.rings
  if (acres !== null && (!Number.isFinite(acres) || acres < 0))
    throw new InvalidEvidence('INVALID_ACREAGE')
  if (!Array.isArray(rings) || !rings.length) throw new InvalidEvidence('MISSING_GEOMETRY')
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some((pt) => !Array.isArray(pt) || pt.length !== 2 || !point(pt[0], pt[1])) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1] ||
      new Set(ring.map((pt) => pt.join())).size < 3
    )
      throw new InvalidEvidence('INVALID_BOUNDARY')
  }
  // The schema cannot represent holes or multiple polygons as one ring.
  return rings.length === 1
    ? rings[0].map(([longitude, latitude]) => ({ longitude, latitude }))
    : null
}
export async function handler(ctx) {
  const evidence = read(ctx)
  if ('outcome' in evidence) return evidence.outcome
  const { p, id, data, doc, request, original_url } = evidence
  let site, location, property, snapshot, tax, polygon
  try {
    ;({ site, location, property, snapshot } = facts(p, data, id))
    tax = appraisal(p)
    polygon = boundary(data.features[0], p.PARCEL_ACRES)
  } catch (e) {
    if (e instanceof InvalidEvidence) return ctx.reject(e.code)
    throw e
  }
  const trace = (k, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', k], { entity, field })
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(type, data) {
    await ctx.writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  for (const [k, f] of [
    ['PARCEL_ID', 'parcel_identifier'],
    ['PARCEL_ID', 'property_type'],
    ['SUBDIV_NAME', 'subdivision'],
    ['BUILT_YR', 'property_structure_built_year'],
    ['EFFBUILT_YR', 'property_effective_built_year'],
    ['PROP_CLASS', 'property_usage_type'],
    ['HOUSE_CNT', 'number_of_units'],
  ])
    if (property[f] != null) trace(k, 'property', f)
  for (const [coord, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', coord], { entity: 'location', field })
  for (const field of [
    'street_number',
    'street_name',
    'street_pre_directional_text',
    'street_post_directional_text',
    'street_suffix_type',
    'unit_identifier',
    'route_number',
  ])
    if (site[field]) trace('PARCEL_ADD', 'normalized_address', field)
  trace('PARCEL_CITY', 'normalized_address', 'city_name')
  trace('COUNTY_NAME', 'normalized_address', 'county_name')
  await ctx.writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  if (snapshot) trace('CURRENT_ASOF', 'file', 'name')
  await emit('file', {
    name:
      'Washington County LIR' +
      snapshot +
      ', UGRC SGID via Esri ArcGIS (selected and normalized, CC BY 4.0 https://creativecommons.org/licenses/by/4.0/)',
    original_url,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  if (tax) {
    trace('TOTAL_MKT_VALUE', 'tax', 'property_market_value_amount')
    if (tax.property_land_amount) trace('LAND_MKT_VALUE', 'tax', 'property_land_amount')
    await emit('tax', tax)
    await link('property_has_tax', 'property', 'tax')
  }
  trace('PARCEL_ID', 'parcel', 'parcel_identifier')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (polygon) {
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], {
      entity: 'geometry',
      field: 'polygon',
    })
    await emit('geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = p.PARCEL_ACRES
  if (acres > 0) {
    for (const field of ['lot_size_acre', 'lot_type']) trace('PARCEL_ACRES', 'lot', field)
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: null,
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
    })
    await link('property_has_lot', 'property', 'lot')
  }
}
