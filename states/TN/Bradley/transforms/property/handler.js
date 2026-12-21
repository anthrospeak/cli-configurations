// Bradley GIS Parcel Query, public CAMA snapshot. Request only non-party fields.
const url =
  'https://services1.arcgis.com/Ev0M319ggvf3XvKr/arcgis/rest/services/Parcel_Query/FeatureServer/0/query'
const fields =
  'AccountNum,County_ID,ParcelID,GISKey,GISLINK,Map_1,Group1,Parcel_1,PI,SPI,AddrNum,AddrNumSuf,StName,FullAddr,LocCityCounty,LocationZip,PropType,ImprovedStatus,YearBuilt,BldSqFt,SubdName,SubdLot,SubdBlock,Zoning,CALC_ACRE,YearID,Tax_Year,LandValue,BldValue,YardItemValue,TotalValue,AssessValue,SaleDate,DeedRef'
const valid = (id) =>
  typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id) && (id.length < 10 || id <= '2147483647')
const query = (id) => ({
  where: ['AccountNum=' + id],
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
  const p = d.features[0]?.attributes,
    keys = fields.split(',')
  // AccountNum is an ArcGIS integer. Compare its exact decimal spelling to the seed string.
  if (
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    !Number.isSafeInteger(p.AccountNum) ||
    String(p.AccountNum) !== id ||
    p.County_ID !== 6
  )
    return null
  // Only unambiguous base interests. Keep the assessor ParcelID verbatim across publications.
  if (
    typeof p.ParcelID !== 'string' ||
    !/^(?!000)\d{3}[A-Z ] [A-Z ] (?!000\.00)\d{3}\.\d{2} 000$/.test(p.ParcelID) ||
    p.SPI !== '000' ||
    p.PI !== '' ||
    p.GISKey !== p.ParcelID.slice(0, -4) ||
    p.GISKey !== p.Map_1 + ' ' + p.Group1 + ' ' + p.Parcel_1 ||
    p.GISLINK !== '006' + p.GISKey.replace('.', '')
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
  const id = /^AccountNum=([0-9]+)$/.exec(q?.where?.[0])?.[1]
  if (!valid(id) || (request_identifier !== undefined && request_identifier !== id))
    return { outcome: ctx.reject('INVALID_ACCOUNT') }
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
  // The Parcel Search popup in Bradley GIS map ba9449f5b02f467aad03d58c2d92b55f
  // labels this joined CAMA roll Tax Year 2021. Tax_Year belongs to older parcel geometry.
  if (p.YearID !== 2021 || p.Tax_Year !== '2018')
    throw new InvalidEvidence('UNVERIFIED_ROLL_VINTAGE')
  if (
    ![p.AddrNum, p.StName, p.FullAddr].every((v) => typeof v === 'string') ||
    ![
      p.AddrNum,
      p.AddrNumSuf,
      p.StName,
      p.FullAddr,
      p.LocCityCounty,
      p.LocationZip,
      p.SubdName,
      p.SubdBlock,
      p.SubdLot,
      p.PropType,
      p.ImprovedStatus,
      p.Zoning,
    ].every((v) => v === null || (typeof v === 'string' && !/[\r\n]/.test(v)))
  )
    throw new InvalidEvidence('INVALID_PROPERTY_FIELDS')
  const number = clean(p.AddrNum),
    street = clean(p.StName)
  if (
    !number ||
    !street ||
    clean(p.AddrNumSuf) ||
    clean(p.FullAddr) !== number + ' ' + street ||
    /\b(?:UNK|UNAVAILABLE|UNNAMED|NOT ASSIGNED|INVALID|TEST|UNDETERMINED|UNADDRESSED|NA|UNDEFINED|NOT AVAILABLE|PLACEHOLDER|TBC|PENDING|UNDEVELOPED|MULTIPLE|VARIOUS|REDACTED)\b/.test(
      street,
    )
  )
    throw new InvalidEvidence('INVALID_SITUS')
  const site = { ...address(number, street), county_name: 'Bradley' }
  // City/county labels are jurisdictions, not necessarily postal cities.
  const postal = clean(p.LocationZip)
  if (postal) {
    const match = /^(37\d{3})(?:-(\d{4}))?$/.exec(postal)
    if (!match) throw new InvalidEvidence('INVALID_SITUS_ZIP')
    site.postal_code = match[1]
    site.plus_four_postal_code = match[2] ?? null
  }
  const location = {
    block: clean(p.SubdBlock) || null,
    lot: clean(p.SubdLot) || null,
    section: null,
    township: null,
    range: null,
  }
  const property = {
    parcel_identifier: p.ParcelID,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const usage = {
    '00 - RESIDENTIAL': 'Residential',
    '08 - COMMERCIAL': 'Commercial',
    '09 - INDUSTRIAL': 'Industrial',
    '11 - AGRICULTURAL': 'Agricultural',
  }[clean(p.PropType)]
  if (usage) property.property_usage_type = usage
  const sub = clean(p.SubdName)
  if (sub && sub !== '-') property.subdivision = sub.replace(/^(.+) - \1$/, '$1')
  const zone = clean(p.Zoning)
  if (zone && !['-', 'N/A', 'UNKNOWN', 'NONE'].includes(zone)) property.zoning = zone
  const status = clean(p.ImprovedStatus)
  if (status === 'IMPROVED - IMPROVED') property.build_status = 'Improved'
  if (status === 'VACANT - VACANT') {
    if (p.YearBuilt || p.BldSqFt || p.BldValue) throw new InvalidEvidence('CONFLICTING_VACANCY')
    property.build_status = 'VacantLand'
  }
  if (p.YearBuilt !== null) {
    if (!Number.isInteger(p.YearBuilt) || p.YearBuilt < 1700 || p.YearBuilt > p.YearID)
      throw new InvalidEvidence('INVALID_BUILD_YEAR')
    property.property_structure_built_year = p.YearBuilt
  }
  return { property, site, location }
}
function assessment(p) {
  if (
    ![p.LandValue, p.BldValue, p.YardItemValue, p.TotalValue, p.AssessValue].every(
      (v) => Number.isSafeInteger(v) && v >= 0,
    ) ||
    p.LandValue + p.BldValue + p.YardItemValue !== p.TotalValue ||
    !p.TotalValue ||
    p.AssessValue > p.TotalValue
  )
    throw new InvalidEvidence('INCONSISTENT_VALUATION')
  // Yard items participate in the reconciliation but are not building value or a bill.
  return {
    tax_year: p.YearID,
    property_land_amount: p.LandValue,
    property_building_amount: p.BldValue,
    property_assessed_value_amount: p.AssessValue,
    ...(clean(p.PropType) === '00 - RESIDENTIAL'
      ? { property_market_value_amount: p.TotalValue }
      : {}),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}
// One sale slot. No evidence that the full consideration belongs to this parcel.
function transfer(p) {
  if (p.SaleDate === null) return null
  if (
    !Number.isSafeInteger(p.SaleDate) ||
    p.SaleDate % 86400000 ||
    p.SaleDate <= Date.UTC(1900, 0, 1) ||
    p.SaleDate > Date.UTC(p.YearID, 4, 3)
  )
    throw new InvalidEvidence('INVALID_SALE_DATE')
  return { ownership_transfer_date: new Date(p.SaleDate).toISOString().slice(0, 10) }
}
export async function handler(ctx) {
  const evidence = read(ctx)
  if ('outcome' in evidence) return evidence.outcome
  const { p, doc, request, original_url } = evidence
  let site, location, property, tax, sale
  try {
    ;({ site, location, property } = facts(p))
    tax = assessment(p)
    sale = transfer(p)
    if (p.CALC_ACRE !== null && (!Number.isFinite(p.CALC_ACRE) || p.CALC_ACRE < 0))
      throw new InvalidEvidence('INVALID_ACREAGE')
  } catch (e) {
    if (e instanceof InvalidEvidence) return ctx.reject(e.code)
    throw e
  }
  const trace = (k, entity, field) =>
    ctx.map('cama', ['features', 0, 'attributes', k], { entity, field })
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(type, data) {
    await ctx.writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  for (const [key, field] of [
    ['ParcelID', 'parcel_identifier'],
    ['ParcelID', 'property_type'],
    ['PropType', 'property_usage_type'],
    ['SubdName', 'subdivision'],
    ['Zoning', 'zoning'],
    ['ImprovedStatus', 'build_status'],
    ['YearBuilt', 'property_structure_built_year'],
  ])
    if (property[field] != null) trace(key, 'property', field)
  for (const [k, field] of [
    ['SubdBlock', 'block'],
    ['SubdLot', 'lot'],
  ])
    if (location[field]) trace(k, 'location', field)
  for (const [key, value] of Object.entries(site)) {
    if (value === null) continue
    trace(
      key === 'street_number'
        ? 'AddrNum'
        : ['country_code', 'state_code', 'county_name'].includes(key)
          ? 'County_ID'
          : key.includes('postal_code')
            ? 'LocationZip'
            : 'StName',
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
    name: 'Bradley County GIS, Parcel Query (2021)',
    original_url,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  for (const [k, f] of [
    ['YearID', 'tax_year'],
    ['LandValue', 'property_land_amount'],
    ['BldValue', 'property_building_amount'],
    ['AssessValue', 'property_assessed_value_amount'],
    ['TotalValue', 'property_market_value_amount'],
  ])
    if (tax[f] != null) trace(k, 'tax', f)
  await emit('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  if (sale) {
    trace('SaleDate', 'sales_history', 'ownership_transfer_date')
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  trace('ParcelID', 'parcel', 'parcel_identifier')
  await emit('parcel', { parcel_identifier: p.ParcelID })
  await link('property_has_parcel', 'property', 'parcel')
  const acres = p.CALC_ACRE
  if (Number.isFinite(acres) && acres > 0) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    lot.lot_size_acre = acres
    lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    for (const field of ['lot_size_acre', 'lot_type']) trace('CALC_ACRE', 'lot', field)
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
}
