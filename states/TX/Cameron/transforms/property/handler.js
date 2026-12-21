// Cameron Appraisal District via City of Brownsville GIS, Esri ArcGIS item 222551651b654cbf90d348b8ac8cd3be.
// https://www.esri.com/en-us/legal/overview. Provisional roll. Exclude all owner and mailing columns.
const url =
  'https://services2.arcgis.com/6oaLMZEZlktbQpyi/arcgis/rest/services/CameronCAD_Parcels_05142025/FeatureServer/0/query'
const fields =
  'PROP_ID,pID,GEO_ID,geoID,propType,pYear,situsNo,sitPfx,sitStr,sitSfx,sitCity,sitZip,situsDispl,subDesc,lvgArea,yrBuilt,acres,sqFt,legal1,deedRecDt,deedDt,deedType,volume,page,docNum,lndHS,lndNHS,agMkt,impHS,impNHS,market,agUse,agLoss,appraised,capLoss,assessed,exportDt'
const valid = (id) => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const query = (id) => ({
  where: ['PROP_ID=' + id],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
})
function parcel(data, id) {
  if (
    !valid(id) ||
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
    !Number.isSafeInteger(p.PROP_ID) ||
    String(p.PROP_ID) !== id ||
    p.pID !== p.PROP_ID ||
    typeof p.GEO_ID !== 'string' ||
    !p.GEO_ID.trim() ||
    p.geoID !== p.GEO_ID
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
const date = (v) =>
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  v > '1900-01-01' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
function facts(p, data, id) {
  if (upper(p.propType) !== 'R') throw new InvalidEvidence('UNSUPPORTED_PARCEL_TYPE')
  const number = upper(p.situsNo),
    city = upper(p.sitCity),
    zip = text(p.sitZip)
  const display = upper(p.situsDispl)
  const expectedSite = [number, upper(p.sitPfx), upper(p.sitStr), upper(p.sitSfx), city, 'TX']
    .filter(Boolean)
    .join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5}/.test(number) ||
    !/^[A-Z][A-Z .'-]+$/.test(city) ||
    /^(?:NONE|N A|NA|TBD|UNKNOWN|UNASSIGNED|NULL|CITY|NO CITY|UNK|NOT AVAILABLE|REDACTED|X+)$/.test(
      city,
    ) ||
    (zip && !/^785\d{2}(?:-?\d{4})?$/.test(zip)) ||
    display !== [expectedSite, zip].filter(Boolean).join(' ')
  )
    throw new InvalidEvidence('INVALID_SITUS')
  const legal = text(p.legal1)
  // Separate explicit direction, route and unit tokens from the CAD street fields.
  const dir = /^(?:[NS][EW]?|[EW])$/
  const suffix =
    /^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|PT|BND|PATH|RUN|WALK|PASS|XING)$/
  const parts = [upper(p.sitStr), upper(p.sitSfx)].filter(Boolean).join(' ')
  const match = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(parts)
  const unit = match?.[1] ?? null
  const words = (match ? parts.slice(0, match.index) : parts).split(' ')
  let pre = upper(p.sitPfx)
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
    !text(p.sitStr) ||
    (pre && !dir.test(pre)) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    /^\d+ /.test(street) ||
    words.some((w) => dir.test(w) || /^(?:AND|OR|AT)$/.test(w)) ||
    suffix.test(words.at(-1)) ||
    Object.hasOwn(aliases, words.at(-1)) ||
    bad.test(street.replaceAll('.', '')) ||
    (unit && (bad.test(unit) || /^0+$/.test(unit))) ||
    (text(p.sitSfx) && !type && !match && !post)
  )
    throw new InvalidEvidence('AMBIGUOUS_STREET')
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/i.test(legal)
  const units = [...legal.toUpperCase().matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
  if (
    (condo && !unit) ||
    units.length > 1 ||
    units.some((m) => m[1] !== unit) ||
    /\bUNITS?\s+#?[A-Z0-9-]+\s*(?:,\s*[A-Z]?\d+[A-Z]?\b(?![.%])|&|AND\b)/i.test(legal)
  )
    throw new InvalidEvidence('AMBIGUOUS_CONDO_UNIT')
  const site = {
    country_code: 'US',
    state_code: 'TX',
    county_name: 'Cameron',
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
  const property = {
    parcel_identifier: id,
    property_type: condo ? 'Unit' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (
    text(p.subDesc) &&
    !/^(-+|N\/?A|NONE|UNKNOWN|UNASSIGNED|NULL|NOT APPLICABLE)$/i.test(text(p.subDesc))
  )
    property.subdivision = text(p.subDesc)
  if (
    p.exportDt !== text(p.exportDt) ||
    !date(p.exportDt) ||
    text(p.exportDt) > new Date().toISOString().slice(0, 10)
  )
    throw new InvalidEvidence('INVALID_EXPORT_DATE')
  if (p.yrBuilt) {
    if (
      !Number.isInteger(p.yrBuilt) ||
      p.yrBuilt < 1700 ||
      p.yrBuilt > Number(p.exportDt.slice(0, 4))
    )
      throw new InvalidEvidence('INVALID_BUILD_YEAR')
    property.property_structure_built_year = p.yrBuilt
  }
  if (p.lvgArea) {
    if (!Number.isFinite(p.lvgArea) || p.lvgArea < 10)
      throw new InvalidEvidence('INVALID_LIVING_AREA')
    property.livable_floor_area = String(p.lvgArea)
  }
  // CAD lot and block codes can differ from the labels printed in the legal description.
  const pair = /\bLOT ([A-Z0-9]+) (?:BLK|BLOCK) ([A-Z0-9]+)(?=$| [A-Z])/i.exec(legal)
  const single =
    pair &&
    !/\b(?:PT|PART|LOTS?|BLK|BLOCK)\b/i.test(legal.replace(pair[0], '')) &&
    !/(?: AND | & |,|\/)/i.test(legal)
  const lot = single ? pair[1] : null,
    block = single ? pair[2] : null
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
    block,
    lot,
  }
  return { site, property, location }
}
function point(x, y) {
  return (
    Number.isFinite(x) && Number.isFinite(y) && x > -98.1 && x < -96.9 && y > 25.75 && y < 26.65
  )
}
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
  const id = /^PROP_ID=(\d+)$/.exec(q?.where?.[0])?.[1]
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
// Reconcile the CAD value ladder. No tax rates, charges or payment amounts in this layer.
function appraisal(p) {
  const year = p.pYear
  const values = [
    p.lndHS,
    p.lndNHS,
    p.impHS,
    p.impNHS,
    p.agMkt,
    p.market,
    p.agUse,
    p.agLoss,
    p.appraised,
    p.capLoss,
    p.assessed,
  ]
  if (values.every((v) => v === null)) return null
  if (
    !Number.isInteger(year) ||
    year !== Number(p.exportDt.slice(0, 4)) ||
    values.some((v) => !Number.isFinite(v) || v < 0 || v > Number.MAX_SAFE_INTEGER)
  )
    throw new InvalidEvidence('INVALID_APPRAISAL')
  const land = p.lndHS + p.lndNHS + p.agMkt,
    building = p.impHS + p.impNHS
  if (
    [
      land + building - p.market,
      p.agMkt - p.agUse - p.agLoss,
      p.market - p.agLoss - p.appraised,
      p.appraised - p.capLoss - p.assessed,
    ].some((v) => Math.abs(v) > 0.005)
  )
    throw new InvalidEvidence('INCONSISTENT_APPRAISAL')
  const tax = {
    tax_year: year,
    property_land_amount: land,
    property_building_amount: building,
    property_market_value_amount: p.market,
    property_assessed_value_amount: p.assessed,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
  if (p.agMkt > 0) tax.agricultural_valuation_amount = p.agUse
  return tax
}
// Use the deed date, never the recording, export or appraisal date. No parcel consideration.
function transfer(p) {
  const issued = text(p.deedDt),
    recorded = text(p.deedRecDt)
  if (!issued) return null
  if (
    !date(issued) ||
    issued === '1970-01-01' ||
    issued > p.exportDt ||
    (recorded && (!date(recorded) || recorded < issued || recorded > p.exportDt))
  )
    throw new InvalidEvidence('INVALID_TRANSFER_DATE')
  // Limit this transfer slot to observed deed codes. Do not expand the codes into instrument types.
  if (!/^(?:WD|WDL|GW3)$/.test(upper(p.deedType))) return null
  const deed = {}
  for (const [k, f] of [
    ['docNum', 'instrument_number'],
    ['volume', 'volume'],
    ['page', 'page'],
  ]) {
    const ref = text(p[k])
    if (!ref || /^0+$/.test(ref)) continue
    if (!/^[A-Z0-9-]+$/i.test(ref) || !/[1-9]/.test(ref))
      throw new InvalidEvidence('INVALID_DEED_REFERENCE')
    deed[f] = ref
  }
  if (!deed.instrument_number && !(deed.volume && deed.page)) return null
  return { date: issued, deed }
}
function boundary(feature, acres, sqFt) {
  if (sqFt != null && (!Number.isFinite(sqFt) || sqFt < 0 || (sqFt > 0 && sqFt < 1)))
    throw new InvalidEvidence('INVALID_LOT_AREA')
  const rings = feature.geometry?.rings
  if (acres !== null && (!Number.isFinite(acres) || acres < 0))
    throw new InvalidEvidence('INVALID_ACREAGE')
  // Allow rounding of the reported acreage while declining incompatible lot areas.
  if (acres > 0 && sqFt > 0 && Math.abs(acres * 43560 - sqFt) > Math.max(44, sqFt * 0.01))
    throw new InvalidEvidence('LOT_AREA_CONFLICT')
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
  let site, location, property, tax, history, polygon
  try {
    ;({ site, location, property } = facts(p, data, id))
    tax = appraisal(p)
    history = transfer(p)
    polygon = boundary(data.features[0], p.acres, p.sqFt)
  } catch (e) {
    if (e instanceof InvalidEvidence) return ctx.reject(e.code)
    throw e
  }
  const trace = (k, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', k], { entity, field })
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(type, data, key = type) {
    await ctx.writeJson(key, data)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }

  for (const [k, f] of [
    ['PROP_ID', 'parcel_identifier'],
    ['pID', 'parcel_identifier'],
    ['legal1', 'property_legal_description_text'],
    ['subDesc', 'subdivision'],
    ['yrBuilt', 'property_structure_built_year'],
    ['lvgArea', 'livable_floor_area'],
  ])
    if (property[f] != null) trace(k, 'property', f)
  trace(property.property_type === 'Unit' ? 'legal1' : 'propType', 'property', 'property_type')
  for (const field of ['block', 'lot']) if (location[field]) trace('legal1', 'location', field)
  for (const [coord, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', coord], { entity: 'location', field })
  for (const [k, f] of [
    ['situsNo', 'street_number'],
    ['sitStr', 'street_name'],
    ['sitCity', 'city_name'],
    ['situsDispl', 'state_code'],
    ['sitZip', 'postal_code'],
    ['sitZip', 'plus_four_postal_code'],
    ['sitStr', 'route_number'],
  ])
    if (site[f]) trace(k, 'normalized_address', f)
  for (const f of [
    'street_pre_directional_text',
    'street_post_directional_text',
    'street_suffix_type',
    'unit_identifier',
  ]) {
    if (site[f]) trace('situsDispl', 'normalized_address', f)
  }
  await ctx.writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Cameron Appraisal District provisional roll via City of Brownsville GIS, Esri ArcGIS',
    original_url,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  if (tax) {
    for (const [k, f] of [
      ['pYear', 'tax_year'],
      ['lndHS', 'property_land_amount'],
      ['lndNHS', 'property_land_amount'],
      ['agMkt', 'property_land_amount'],
      ['impHS', 'property_building_amount'],
      ['impNHS', 'property_building_amount'],
      ['market', 'property_market_value_amount'],
      ['assessed', 'property_assessed_value_amount'],
      ['agUse', 'agricultural_valuation_amount'],
    ])
      if (tax[f] != null) trace(k, 'tax', f)
    await emit('tax', tax)
    await link('property_has_tax', 'property', 'tax')
  }
  if (history) {
    trace('deedDt', 'sales_history', 'ownership_transfer_date')
    await emit('sales_history', { ownership_transfer_date: history.date })
    await link('property_has_sales_history', 'property', 'sales_history')
    if (Object.keys(history.deed).length) {
      for (const [k, f] of [
        ['docNum', 'instrument_number'],
        ['volume', 'volume'],
        ['page', 'page'],
      ])
        if (history.deed[f]) trace(k, 'deed', f)
      await emit('deed', history.deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
  }
  trace('PROP_ID', 'parcel', 'parcel_identifier')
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
  const acres = p.acres
  if (acres > 0) {
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      trace(field === 'lot_area_sqft' ? 'sqFt' : 'acres', 'lot', field)
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: p.sqFt > 0 ? Math.round(p.sqFt) : null,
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
