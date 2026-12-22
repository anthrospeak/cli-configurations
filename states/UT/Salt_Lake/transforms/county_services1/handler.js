// Utah UGRC SGID, Salt Lake County LIR via Esri, item 6f900727e16d4ce1a83f2a1ec1d82e60.
// https://gis.utah.gov/documentation/policy/license/ (CC BY 4.0). Selected fields only.
const url =
  'https://services1.arcgis.com/99lidPhWCzftIe9K/ArcGIS/rest/services/Parcels_SaltLake_LIR/FeatureServer/0/query'
const fields =
  'COUNTY_NAME,COUNTY_ID,PARCEL_ID,PARCEL_ADD,PARCEL_CITY,PARCEL_ACRES,PROP_CLASS,HOUSE_CNT,SUBDIV_NAME,BUILT_YR,EFFBUILT_YR,CURRENT_ASOF,TOTAL_MKT_VALUE,LAND_MKT_VALUE'
const valid = (id) =>
  typeof id === 'string' && /^\d{14}$/.test(id) && /[1-9]/.test(id)
const query = (id) => ({
  where: ["PARCEL_ID = '" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
})
// One APN may have multiple features with different buildings. Never choose the first.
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
    !Array.isArray(data.fields) ||
    data.fields.length !== keys.length ||
    !keys.every((k) => data.fields.some((f) => f?.name === k)) ||
    Object.keys(data.fieldAliases ?? {}).some((k) => !keys.includes(k)) ||
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    p.PARCEL_ID !== id ||
    p.COUNTY_NAME !== 'Salt Lake County' ||
    p.COUNTY_ID !== '18'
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
function address(p) {
  const city = upper(p.PARCEL_CITY)
  const street = upper(p.PARCEL_ADD)
  if (!city || !street) return null
  if (/[\r\n]/.test(p.PARCEL_ADD) || /[\r\n]/.test(p.PARCEL_CITY))
    throw new InvalidEvidence('AMBIGUOUS_SITUS')
  const invalid =
    /\b(?:NONE|NULL|UNKNOWN|UNK|UNASSIGNED|UNNAMED|REDACTED|CONFIDENTIAL|NA|N A|NO ADDRESS|TBD|VACANT|MULTIPLE|VARIOUS|UNAVAILABLE|NOT AVAILABLE|NOT APPLICABLE|UNDEFINED|NO NAME|NO STREET|NONAME|NOT FOUND|TBA|PENDING|TEST|NO CITY|NOT ASSIGNED|UNINCORPORATED|UNDETERMINED|NO SITUS|NOT PROVIDED|X{2,})\b/
  if (!/^[A-Z][A-Z '-]+$/.test(city) || invalid.test(city) || invalid.test(street))
    throw new InvalidEvidence('INVALID_SITUS')
  const unit = / (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(street)
  const parts = (unit ? street.slice(0, unit.index) : street).split(' ')
  const number = parts.shift()
  const dir = /^(?:[NS][EW]?|[EW])$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const names = {
    STREET: 'ST',
    ROAD: 'RD',
    COURT: 'CT',
    DRIVE: 'DR',
    AVENUE: 'AVE',
    LANE: 'LN',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
    COVE: 'CV',
    PLACE: 'PL',
  }
  const last = parts.at(-1)
  const ending = Object.hasOwn(names, last) ? names[last] : last
  const suffix =
    /^(ST|AVE|RD|LN|CT|CV|WAY|BLVD|CIR|TRL|LOOP|DR|PKWY|PL|RUN|TER|PT|VW|RDG|PASS|XING|WALK|BND|PATH)$/
  const type = parts.length > 1 && suffix.test(ending) ? ending : null
  if (type) parts.pop()
  const name = parts.join(' ')
  // A Utah grid street can be numeric with a trailing compass direction.
  const grid = /^\d{1,5}$/.test(name) && post && !type
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5}/.test(number) ||
    (!grid && (!type || !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) || !/[A-Z]/.test(name))) ||
    (!grid && parts.some((s) => /^\d+$/.test(s))) ||
    (parts.length > 1 && suffix.test(parts.at(-1))) ||
    parts.some(
      (s) =>
        dir.test(s) ||
        /^(?:AND|OR|BOX|PO|LOT|APT|UNIT|STE|SUITE|TRLR|BLDG|HWY|HIGHWAY|AT|RR|ROUTE|SPACE|NO)$/.test(
          s,
        ),
    ) ||
    (unit && /^0+$/.test(unit[1]))
  )
    throw new InvalidEvidence('AMBIGUOUS_SITUS')
  return {
    country_code: 'US',
    state_code: 'UT',
    county_name: 'Salt Lake',
    city_name: city,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
function point(x, y) {
  return (
    Number.isFinite(x) && Number.isFinite(y) && x > -112.31 && x < -111.54 && y > 40.4 && y < 40.93
  )
}
function propertyFacts(p, year) {
  const property = {
    parcel_identifier: p.PARCEL_ID,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const usage = text(p.PROP_CLASS)
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(usage))
    property.property_usage_type = usage
  const subdivision = text(p.SUBDIV_NAME)
  if (
    subdivision &&
    !/^(?:\(?NONE\)?|N\/?A|UNASSIGNED|UNKNOWN|NULL|NO SUBDIVISION|-+)$/i.test(subdivision)
  )
    property.subdivision = subdivision
  // Only emit housing units and effective year with evidence of a building.
  const built = p.BUILT_YR
  if (built != null && built !== 0) {
    if (!Number.isInteger(built) || built < 1700 || built > year || usage === 'Vacant')
      throw new InvalidEvidence('INVALID_BUILD_YEAR')
    property.property_structure_built_year = built
    const effective = p.EFFBUILT_YR
    if (effective != null && effective !== 0) {
      if (!Number.isInteger(effective) || effective < 1700 || effective > year)
        throw new InvalidEvidence('INVALID_EFFECTIVE_YEAR')
      property.property_effective_built_year = effective
    }
    const count = text(p.HOUSE_CNT)
    if (usage === 'Residential' && /^[1-9]\d{0,4}$/.test(count))
      property.number_of_units = Number(count)
  }
  return property
}
function appraisal(p, year) {
  const market = p.TOTAL_MKT_VALUE,
    land = p.LAND_MKT_VALUE
  for (const amount of [market, land])
    if (
      amount != null &&
      (!Number.isFinite(amount) || amount < 0 || amount > Number.MAX_SAFE_INTEGER)
    )
      throw new InvalidEvidence('INVALID_APPRAISAL')
  if (market == null || market === 0) return null
  if (land > market) throw new InvalidEvidence('CONFLICTING_APPRAISAL')
  return {
    tax_year: year,
    property_market_value_amount: market,
    property_land_amount: land,
    property_building_amount: null,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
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
      ring.some((pt) => !Array.isArray(pt) || !point(pt[0], pt[1])) ||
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
  // https://gis.utah.gov/products/sgid/cadastre/parcels/ lists Salt Lake LIR as 2026.
  // CURRENT_ASOF is a snapshot date. Stop for review when this roll changes.
  if (!Number.isSafeInteger(p.CURRENT_ASOF)) return ctx.reject('INVALID_ROLL_DATE')
  if (p.CURRENT_ASOF !== 1790661600000) return ctx.block('UNVERIFIED_ROLL_VINTAGE')
  const year = 2026
  const pt = data.features[0].centroid
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !point(pt?.x, pt?.y)
  )
    return ctx.reject('INVALID_LOCATION')
  const location = {
    longitude: pt.x,
    latitude: pt.y,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  }
  let site, property, tax, polygon
  try {
    site = address(p)
    if (!site) return ctx.skip('NO_SITUS')
    property = propertyFacts(p, year)
    tax = appraisal(p, year)
    polygon = boundary(data.features[0], p.PARCEL_ACRES)
  } catch (e) {
    if (e instanceof InvalidEvidence) return ctx.reject(e.code)
    throw e
  }
  const trace = (k, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', k], { entity, field })
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(type, value) {
    await ctx.writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  for (const [k, f] of [
    ['PARCEL_ID', 'parcel_identifier'],
    ['PARCEL_ID', 'property_type'],
    ['PROP_CLASS', 'property_usage_type'],
    ['SUBDIV_NAME', 'subdivision'],
    ['HOUSE_CNT', 'number_of_units'],
    ['BUILT_YR', 'property_structure_built_year'],
    ['EFFBUILT_YR', 'property_effective_built_year'],
  ])
    if (property[f] != null) trace(k, 'property', f)
  for (const [k, f] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', k], { entity: 'location', field: f })
  for (const f of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
  ])
    if (site[f]) trace('PARCEL_ADD', 'normalized_address', f)
  trace('PARCEL_CITY', 'normalized_address', 'city_name')
  trace('COUNTY_NAME', 'normalized_address', 'county_name')
  await ctx.writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Utah UGRC SGID, Salt Lake County Assessor and Recorder, LIR 2026 via Esri, selected and normalized under https://creativecommons.org/licenses/by/4.0/',
    original_url,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  if (tax) {
    for (const [k, f] of [
      ['CURRENT_ASOF', 'tax_year'],
      ['TOTAL_MKT_VALUE', 'property_market_value_amount'],
      ['LAND_MKT_VALUE', 'property_land_amount'],
    ])
      if (tax[f] != null) trace(k, 'tax', f)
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
