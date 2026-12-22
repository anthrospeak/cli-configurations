// Waller County Appraisal District, Esri ArcGIS item a5986a1afdb24caab9a22a18be4d0cc5.
// https://www.esri.com/en-us/legal/overview
// Direct parcel lookup only. owner_tax_yr is the roll label. Exclude owner and mailing columns.
const url =
  'https://services3.arcgis.com/KKhSlBnH1Rm0YK62/arcgis/rest/services/WallerCADWebService/FeatureServer/0/query'
const fields =
  'prop_id,prop_id_text,county,situs_num,situs_street_prefx,situs_street,situs_street_sufix,situs_city,situs_state,situs_zip,legal_desc,legal_desc2,legal_desc3,legal_acreage,block,tract_or_lot,owner_tax_yr,land_val,imprv_val,market,Deed_Date,Number,Volume,Page'
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{1,10}$/.test(id)
const query = (id) => ({
  where: ['prop_id=' + id],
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
    !Number.isSafeInteger(p.prop_id) ||
    String(p.prop_id) !== id.replace(/^0+/, '') ||
    p.prop_id_text !== id ||
    typeof p.county !== 'string' ||
    p.county.trim() !== 'GWA'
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
function facts(p, data) {
  const legal = [p.legal_desc, p.legal_desc2, p.legal_desc3].map(text).filter(Boolean).join(' ')
  const number = upper(p.situs_num)
  const city = upper(p.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(p.situs_zip))
  // Verify explicit situs components without substituting jurisdiction or mailing fields.
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5}/.test(number) ||
    upper(p.situs_state) !== 'TX' ||
    (!zip && !city) ||
    (text(p.situs_zip) && (!zip || !/^77[348]\d\d$/.test(zip[1]))) ||
    (city && !/^[A-Z]+(?:[ '-][A-Z]+)*$/.test(city)) ||
    /^(?:UNKNOWN|NONE|NULL|NA|UNASSIGNED|UNINCORPORATED|NO CITY|N A|TBD|TBA|NOT AVAILABLE|NOT APPLICABLE|NOT ASSIGNED|UNDEFINED|UNAVAILABLE|UNDETERMINED|VARIOUS|MULTIPLE|MISSING|CONFIDENTIAL|REDACTED|X+)$/.test(
      city,
    )
  )
    throw new InvalidEvidence('INVALID_SITUS')

  // Street types and unit designators can appear in the street or suffix.
  const dir = /^(?:[NS][EW]?|[EW])$/
  const suffix =
    /^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|PT|BND|PATH|RUN|WALK|PASS|XING)$/
  const parts = [upper(p.situs_street), upper(p.situs_street_sufix)].filter(Boolean).join(' ')
  const match = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(parts)
  const unit = match?.[1] ?? null
  const words = (match ? parts.slice(0, match.index) : parts).split(' ')
  let pre = upper(p.situs_street_prefx)
  if (dir.test(words[0]) && !pre) pre = words.shift()
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const longType = {
    ROAD: 'RD',
    STREET: 'ST',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    COVE: 'CV',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    CIRCLE: 'CIR',
    TERRACE: 'TER',
  }
  if (words.length > 1 && Object.hasOwn(longType, words.at(-1)))
    words[words.length - 1] = longType[words.at(-1)]
  const type = words.length > 1 && suffix.test(words.at(-1)) ? words.pop() : null
  const street = words.join(' ')
  const route = /^(?:SH|FM|HWY|CR|COUNTY ROAD|STATE HIGHWAY|BUSINESS SH) (\d+[A-Z]?)$/.exec(street)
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
    bad.test(street.replaceAll('.', '')) ||
    (unit && (bad.test(unit) || /^0+$/.test(unit))) ||
    (text(p.situs_street_sufix) && !type && !match && !post)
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
    county_name: 'Waller',
    city_name: city || null,
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: route?.[1] ?? null,
  }
  const property = {
    parcel_identifier: p.prop_id_text,
    property_type: condo ? 'Unit' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  // Do not collapse a list of blocks or a partial lot into a single legal lot.
  const block = /^[A-Z0-9]+$/i.test(text(p.block)) ? text(p.block) : null
  const tract = text(p.tract_or_lot)
  // Subdivision sections and phases are not survey township sections.
  // Keep the full label after the S-code, including any section number.
  const subdivision = /^S\d+ ([A-Z][A-Z0-9 &.'-]*?),? (?:BLK|BLOCK|LOT|ACRES)\b/i.exec(legal)?.[1]
  if (subdivision && !/\b(?:ABST|TRACT|PT|LOT|BLOCK|BLK|PART|SURVEY)\b/i.test(subdivision))
    property.subdivision = subdivision
  // District block codes may pad numeric labels. Preserve the original field on output.
  const label = (v) => upper(v).replace(/^0+(?=\d+$)/, '')
  const shownBlock = /\b(?:BLK|BLOCK) +([A-Z0-9-]+)\b/i.exec(legal)?.[1]
  const shownLot = /\bLOT +([A-Z0-9-]+)\b/i.exec(legal)?.[1]
  if (shownBlock && block && label(shownBlock) !== label(block))
    throw new InvalidEvidence('CONFLICTING_BLOCK')
  if (
    shownLot &&
    /^[A-Z0-9]+$/i.test(tract) &&
    label(shownLot) !== label(tract) &&
    !/\b(?:PT|PART) LOT\b/i.test(legal)
  )
    throw new InvalidEvidence('CONFLICTING_LOT')
  const lot =
    shownLot &&
    /^[A-Z0-9]+$/i.test(tract) &&
    label(shownLot) === label(tract) &&
    !/\b(?:PT|PART) LOT\b|\bLOT (?:PT|PART)\b|\bLOT [A-Z0-9-]+ *(?:&|AND\b|, *\d)/i.test(legal)
      ? tract
      : null
  const feature = data.features[0],
    pt = feature.centroid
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
    block: block || null,
    lot,
  }
  return { site, property, location }
}
function point(x, y) {
  return Number.isFinite(x) && Number.isFinite(y) && x > -96.4 && x < -95.7 && y > 29.5 && y < 30.5
}
function read(ctx) {
  const { captures, request_identifier, sourceUrl } = ctx.input.captures ?? {}
  if (!Array.isArray(captures) || captures.length !== 1 || captures[0]?.name !== 'parcel')
    return { outcome: ctx.reject('INVALID_CAPTURE_SET') }
  const request = captures[0].request
  const q = request?.multiValueQueryString
  const id = /^prop_id=(\d+)$/.exec(q?.where?.[0])?.[1]
  if (!valid(id) || (request_identifier !== undefined && request_identifier !== id))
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
    (sourceUrl !== undefined && sourceUrl !== href) ||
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
  return { p, data: d, doc, request, original_url: href }
}
// One appraisal roll only. Do not treat market value as a bill or taxable value.
function appraisal(p) {
  const year = p.owner_tax_yr
  const values = [p.land_val, p.imprv_val, p.market]
  if (values.every((v) => v === null)) return null
  if (
    !Number.isInteger(year) ||
    year < 1900 ||
    year > new Date().getUTCFullYear() + 1 ||
    values.some((v) => !Number.isFinite(v) || v < 0 || v > Number.MAX_SAFE_INTEGER) ||
    Math.abs(p.land_val + p.imprv_val - p.market) > 0.005
  )
    throw new InvalidEvidence('INVALID_APPRAISAL')
  return {
    tax_year: year,
    property_land_amount: p.land_val,
    property_building_amount: p.imprv_val,
    property_market_value_amount: p.market,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
}
// One reported transfer. The layer does not establish consideration or an arms-length sale.
function transfer(p) {
  const date = text(p.Deed_Date)
  const deed = {}
  for (const [k, f] of [
    ['Number', 'instrument_number'],
    ['Volume', 'volume'],
    ['Page', 'page'],
  ]) {
    const ref = text(p[k])
    if (!ref) continue
    if (!/^[A-Z0-9-]+$/i.test(ref) || !/[1-9]/.test(ref))
      throw new InvalidEvidence('INVALID_DEED_REFERENCE')
    deed[f] = ref
  }
  if (!date && !Object.keys(deed).length) return null
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
  const iso = m && m[3] + '-' + m[1] + '-' + m[2]
  if (
    !iso ||
    iso <= '1900-01-01' ||
    iso === '1970-01-01' ||
    !Number.isFinite(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso ||
    iso > new Date().toISOString().slice(0, 10) ||
    (Number.isInteger(p.owner_tax_yr) && Number(m[3]) > p.owner_tax_yr)
  )
    throw new InvalidEvidence('INVALID_TRANSFER_DATE')
  return { date: iso, deed }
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
  const { p, data, doc, request, original_url } = evidence
  let site, location, property, tax, history, polygon
  try {
    ;({ site, location, property } = facts(p, data))
    tax = appraisal(p)
    history = transfer(p)
    polygon = boundary(data.features[0], p.legal_acreage)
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

  trace('prop_id_text', 'property', 'parcel_identifier')
  for (const k of ['legal_desc', 'legal_desc2', 'legal_desc3'])
    if (text(p[k])) trace(k, 'property', 'property_legal_description_text')
  if (property.subdivision)
    for (const k of ['legal_desc', 'legal_desc2', 'legal_desc3'])
      if (text(p[k])) trace(k, 'property', 'subdivision')
  trace(
    property.property_type === 'Unit' ? 'legal_desc' : 'prop_id_text',
    'property',
    'property_type',
  )
  for (const [key, field] of [
    ['block', 'block'],
    ['tract_or_lot', 'lot'],
  ])
    if (location[field]) trace(key, 'location', field)
  for (const [coord, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', coord], { entity: 'location', field })
  for (const [k, f] of [
    ['situs_num', 'street_number'],
    ['situs_street', 'street_name'],
    ['situs_city', 'city_name'],
    ['situs_state', 'state_code'],
    ['situs_state', 'country_code'],
    ['county', 'county_name'],
    ['situs_zip', 'postal_code'],
    ['situs_zip', 'plus_four_postal_code'],
    ['situs_street', 'route_number'],
  ])
    if (site[f]) trace(k, 'normalized_address', f)
  for (const f of [
    'street_pre_directional_text',
    'street_post_directional_text',
    'street_suffix_type',
    'unit_identifier',
  ]) {
    if (!site[f]) continue
    for (const k of ['situs_street_prefx', 'situs_street', 'situs_street_sufix'])
      if (text(p[k])) trace(k, 'normalized_address', f)
  }
  await ctx.writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Waller County Appraisal District via Esri ArcGIS',
    original_url,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  if (tax) {
    for (const [k, f] of [
      ['owner_tax_yr', 'tax_year'],
      ['land_val', 'property_land_amount'],
      ['imprv_val', 'property_building_amount'],
      ['market', 'property_market_value_amount'],
    ])
      trace(k, 'tax', f)
    await emit('tax', tax)
    await link('property_has_tax', 'property', 'tax')
  }
  if (history) {
    trace('Deed_Date', 'sales_history', 'ownership_transfer_date')
    await emit('sales_history', { ownership_transfer_date: history.date })
    await link('property_has_sales_history', 'property', 'sales_history')
    if (Object.keys(history.deed).length) {
      for (const [k, f] of [
        ['Number', 'instrument_number'],
        ['Volume', 'volume'],
        ['Page', 'page'],
      ])
        if (history.deed[f]) trace(k, 'deed', f)
      await emit('deed', history.deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
  }
  trace('prop_id_text', 'parcel', 'parcel_identifier')
  await emit('parcel', { parcel_identifier: p.prop_id_text })
  await link('property_has_parcel', 'property', 'parcel')
  if (polygon) {
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], {
      entity: 'geometry',
      field: 'polygon',
    })
    await emit('geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = p.legal_acreage
  if (acres > 0) {
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      trace('legal_acreage', 'lot', field)
    await emit('lot', {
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
    })
    await link('property_has_lot', 'property', 'lot')
  }
}
