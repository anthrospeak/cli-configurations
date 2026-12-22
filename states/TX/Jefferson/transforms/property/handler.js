// Jefferson Central Appraisal District, Esri item b3b34fc3040e47d19d994f72e00a4913.
// https://www.esri.com/en-us/legal/overview. Request only site and appraisal evidence.
const url =
  'https://services.arcgis.com/ZXAF35aJr7XcgDMv/arcgis/rest/services/Parcel_JeffersonCAD/FeatureServer/0/query'
const fields =
  'L35Tax_Parcel_No,L35Tax_Prop_ID,prop_id,geo_id,situs_display,situs,situs_stre,situs_st_1,situs_st_2,situs_city,situs_stat,situs_zip,legal_desc,abs_subdv1,legal_acre,YrBlt,prop_val_yr,market,deed_dt,deed_type_cd,deed_num,Volume,Page'
const valid = (id) => typeof id === 'string' && /^\d{9}$/.test(id) && !/^0+$/.test(id)
const query = (id) => ({
  where: ["L35Tax_Parcel_No = '" + id + "'"],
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
    p.L35Tax_Parcel_No !== id ||
    !Number.isSafeInteger(p.prop_id) ||
    String(p.prop_id).padStart(9, '0') !== id ||
    p.L35Tax_Prop_ID !== p.prop_id ||
    typeof p.geo_id !== 'string' ||
    !p.geo_id.trim()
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
  const number = upper(p.situs),
    city = upper(p.situs_city),
    zip = text(p.situs_zip)
  const display = upper(p.situs_display).replace(/, TX( |$)/, ' TX$1')
  const expectedSite = [
    number,
    upper(p.situs_stre),
    upper(p.situs_st_1),
    upper(p.situs_st_2),
    city,
    'TX',
  ]
    .filter(Boolean)
    .join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5}/.test(number) ||
    !/^[A-Z][A-Z .'-]+$/.test(city) ||
    /^(?:NONE|N A|NA|TBD|UNKNOWN|UNASSIGNED|NULL|CITY|NO CITY|UNK|NOT AVAILABLE|REDACTED|X+)$/.test(
      city,
    ) ||
    (zip && !/^7\d{4}(?:-?\d{4})?$/.test(zip)) ||
    upper(p.situs_stat) !== 'TX' ||
    display !== [expectedSite, zip].filter(Boolean).join(' ')
  )
    throw new InvalidEvidence('INVALID_SITUS')
  const legal = text(p.legal_desc)
  // Separate explicit direction, route and unit tokens from the CAD street fields.
  const dir = /^(?:[NS][EW]?|[EW])$/
  const suffix =
    /^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|PT|BND|PATH|RUN|WALK|PASS|XING)$/
  const parts = [upper(p.situs_st_1), upper(p.situs_st_2)].filter(Boolean).join(' ')
  const match = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(parts)
  // A trailing unit marker in the street cannot consume the separate street suffix.
  if (match && text(p.situs_st_2) && match.index < upper(p.situs_st_1).length)
    throw new InvalidEvidence('AMBIGUOUS_STREET')
  const unit = match?.[1] ?? null
  const words = (match ? parts.slice(0, match.index) : parts).split(' ')
  let pre = upper(p.situs_stre)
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
    !text(p.situs_st_1) ||
    (pre && !dir.test(pre)) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    /^\d+ /.test(street) ||
    words.some((w) => dir.test(w) || /^(?:AND|OR|AT)$/.test(w)) ||
    suffix.test(words.at(-1)) ||
    Object.hasOwn(aliases, words.at(-1)) ||
    bad.test(street.replaceAll('.', '')) ||
    (unit && (bad.test(unit) || /^0+$/.test(unit))) ||
    (text(p.situs_st_2) && !type && !match && !post)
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
  const property = {
    parcel_identifier: id,
    property_type: condo ? 'Unit' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (
    text(p.abs_subdv1) &&
    !/^(-+|N\/?A|NONE|UNKNOWN|UNASSIGNED|NULL|NOT APPLICABLE)$/i.test(text(p.abs_subdv1))
  )
    property.subdivision = text(p.abs_subdv1)

  const built = text(p.YrBlt)
  if (built && !/^0+$/.test(built)) {
    if (
      !/^\d{4}$/.test(built) ||
      Number(built) < 1700 ||
      Number(built) > new Date().getUTCFullYear() + 1
    )
      throw new InvalidEvidence('INVALID_BUILD_YEAR')
    property.property_structure_built_year = Number(built)
  }
  // CAD lot and block codes can differ from the labels printed in the legal description.
  const pair = /\b(?:LOT|LT) ([A-Z0-9]+) (?:BLK|BLOCK) ([A-Z0-9]+)(?=$| [A-Z])/i.exec(legal)
  const single =
    pair &&
    !/\b(?:PT|PART|TR|LTS?|LOTS?|BLK|BLOCK)\b/i.test(legal.replace(pair[0], '')) &&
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
    Number.isFinite(x) && Number.isFinite(y) && x > -94.7 && x < -93.75 && y > 29.45 && y < 30.24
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
  const id = /^L35Tax_Parcel_No = '([^']+)'$/.exec(q?.where?.[0])?.[1]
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
// Only the labeled annual market amount. Component figures do not reconcile to market.
// The CAD can open the following year's provisional roll before calendar year-end.
function appraisal(p) {
  const year = p.prop_val_yr
  if (p.market == null || p.market === 0) return null
  if (
    !Number.isInteger(year) ||
    year < 1900 ||
    year > new Date().getUTCFullYear() + 1 ||
    !Number.isFinite(p.market) ||
    p.market < 0 ||
    p.market > Number.MAX_SAFE_INTEGER
  )
    throw new InvalidEvidence('INVALID_APPRAISAL')
  return {
    tax_year: year,
    property_market_value_amount: p.market,
    property_building_amount: null,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
}
// One dated warranty deed reference only. No allocated consideration or recording date.
function transfer(p) {
  const raw = text(p.deed_dt)
  if (!raw || /^(?:1899-12-30|1900-01-01)(?: 00:00:00)?$/.test(raw)) return null
  const issued = /^(\d{4}-\d\d-\d\d)(?: 00:00:00)?$/.exec(raw)?.[1]
  if (
    !issued ||
    !date(issued) ||
    issued === '1970-01-01' ||
    issued > new Date().toISOString().slice(0, 10)
  )
    throw new InvalidEvidence('INVALID_TRANSFER_DATE')
  if (upper(p.deed_type_cd) !== 'WD') return null
  const deed = {}
  for (const [k, f] of [
    ['deed_num', 'instrument_number'],
    ['Volume', 'volume'],
    ['Page', 'page'],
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
  let site, location, property, tax, history, polygon
  try {
    ;({ site, location, property } = facts(p, data, id))
    tax = appraisal(p)
    history = transfer(p)
    polygon = boundary(data.features[0], p.legal_acre)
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
    ['L35Tax_Parcel_No', 'parcel_identifier'],
    ['legal_desc', 'property_legal_description_text'],
    ['abs_subdv1', 'subdivision'],
    ['YrBlt', 'property_structure_built_year'],
  ])
    if (property[f] != null) trace(k, 'property', f)
  trace(
    property.property_type === 'Unit' ? 'legal_desc' : 'L35Tax_Parcel_No',
    'property',
    'property_type',
  )
  for (const field of ['block', 'lot']) if (location[field]) trace('legal_desc', 'location', field)
  for (const [coord, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', coord], { entity: 'location', field })
  for (const [k, f] of [
    ['situs', 'street_number'],
    ['situs_st_1', 'street_name'],
    ['situs_city', 'city_name'],
    ['situs_stat', 'state_code'],
    ['situs_zip', 'postal_code'],
    ['situs_zip', 'plus_four_postal_code'],
    ['situs_st_1', 'route_number'],
  ])
    if (site[f]) trace(k, 'normalized_address', f)
  for (const f of [
    'street_pre_directional_text',
    'street_post_directional_text',
    'street_suffix_type',
    'unit_identifier',
  ]) {
    if (site[f]) trace('situs_display', 'normalized_address', f)
  }
  await ctx.writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Jefferson Central Appraisal District provisional parcel roll via Esri ArcGIS',
    original_url,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  if (tax) {
    for (const [k, f] of [
      ['prop_val_yr', 'tax_year'],
      ['market', 'property_market_value_amount'],
    ])
      if (tax[f] != null) trace(k, 'tax', f)
    await emit('tax', tax)
    await link('property_has_tax', 'property', 'tax')
  }
  if (history) {
    trace('deed_dt', 'sales_history', 'ownership_transfer_date')
    await emit('sales_history', { ownership_transfer_date: history.date })
    await link('property_has_sales_history', 'property', 'sales_history')

    for (const [k, f] of [
      ['deed_num', 'instrument_number'],
      ['Volume', 'volume'],
      ['Page', 'page'],
    ])
      if (history.deed[f]) trace(k, 'deed', f)
    await emit('deed', history.deed)
    await link('sales_history_has_deed', 'sales_history', 'deed')
    await link('deed_has_file', 'deed', 'file')
  }
  trace('L35Tax_Parcel_No', 'parcel', 'parcel_identifier')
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
  const acres = p.legal_acre
  if (acres > 0) {
    for (const field of ['lot_size_acre', 'lot_type']) trace('legal_acre', 'lot', field)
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
