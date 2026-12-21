const layer = 'https://gis.montgomerytn.gov/gisserver/rest/services/Parcels/MapServer/0/query'
// ParcelNo is the printed map/group/parcel/special-interest number. The numeric
// internal ParcelId changes when the Assessor rolls to another assessment year.
const parcelPattern = /^(\d{3}[A-Z]?) (?:([A-Z]) )?(\d{5}) [A-Z]?\d{3}$/
const linkPattern = /^063\d{3}[A-Z ] [A-Z ] \d{5}$/
function filter(id) {
  if (parcelPattern.test(id)) return "ParcelNo='" + id + "'"
  if (linkPattern.test(id)) return "GISLINK='" + id + "'"
  throw Error('Invalid Montgomery parcel identifier')
}
function cards(data, id) {
  const parts = parcelPattern.exec(data.features?.[0]?.attributes?.ParcelNo)
  if (
    !parts ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw invalidSourceRecord;
  const rows = data.features.map((f) => f.attributes)
  const p = rows[0]
  const gis = '063' + parts[1].padEnd(4) + ' ' + (parts[2] || ' ') + ' ' + parts[3]
  if (
    !Number.isInteger(p.TotalCards) ||
    rows.length !== p.TotalCards ||
    !Number.isSafeInteger(p.ParcelId) ||
    p.ParcelId <= 0
  )
    throw invalidSourceRecord;
  const building = new Set(
    'BldgId BldgNo BldgCardNo BldgType BldgTypeDesc YearBuilt EffYearBuilt Decade AssmtClass BldgMktValue BldgFinalValue BldgImgId ImgPath BldgSketchId SketchPath BaseArea TotalAdjArea LivingArea UnfinishedArea GarageArea NoStories NoUnits NoRooms NoBeds NoBaths NoFireplaces ExtraFixtures BathTile CabMillWork Electrical ExteriorWall FloorFinish FloorSystem Foundation GradeFactor HeatAir InteriorFinish PaintDecor PartitionFactor RoofCoverDeck RoofFraming SizeFactor StructuralFrame OBJECTID SpatialID WebUrl'.split(
      ' ',
    ),
  )
  const seen = new Set(),
    numbers = new Set(),
    ids = new Set()
  for (const r of rows) {
    if (
      (linkPattern.test(id) ? r.GISLINK : r.ParcelNo) !== id ||
      r.COUNTY_ID !== 63 ||
      r.RetiredByRecord ||
      [r.GISLINK, r.CAMA_GISLink, r.ParcelPointGISLINK].some((x) => x !== gis) ||
      !r.WebUrl?.includes('?id=' + r.ParcelId + '&card=' + r.BldgCardNo + '&') ||
      seen.has(r.BldgCardNo) ||
      !Number.isInteger(r.BldgCardNo) ||
      r.BldgCardNo > rows.length ||
      r.BldgCardNo < 0 ||
      (r.BldgCardNo === 0 ? rows.length !== 1 || r.BldgId !== 0 : !(r.BldgId > 0))
    )
      throw invalidSourceRecord;
    if (numbers.has(r.BldgNo) || ids.has(r.BldgId)) throw Error('Repeated building')
    numbers.add(r.BldgNo)
    ids.add(r.BldgId)
    seen.add(r.BldgCardNo)
    // A parcel has one polygon, assessment, situs and last transfer. Only
    // building columns, the card URL and the joined row key may vary.
    if (Object.keys({ ...p, ...r }).some((k) => !building.has(k) && p[k] !== r[k]))
      throw Error('Conflicting parcel cards')
  }
  return rows.sort((a, b) => a.BldgCardNo - b.BldgCardNo)
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffix = {
  RD: 'Rd',
  DR: 'Dr',
  LN: 'Ln',
  CT: 'Ct',
  CIR: 'Cir',
  ST: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  BLVD: 'Blvd',
  PL: 'Pl',
  WAY: 'Way',
  CV: 'Cv',
  TRL: 'Trl',
  TER: 'Ter',
  PKWY: 'Pkwy',
  PIKE: 'Pike',
  HWY: 'Hwy',
  LOOP: 'Loop',
  PT: 'Pt',
  XING: 'Xing',
  WALK: 'Walk',
  SQ: 'Sq',
  PASS: 'Pass',
  PATH: 'Path',
  RUN: 'Run',
  BND: 'Bnd',
  HL: 'Hl',
  TRCE: 'Trce',
  RDG: 'Rdg',
  VW: 'Vw',
  ALY: 'Aly',
  EXPY: 'Expy',
  ROAD: 'Rd',
  STREET: 'St',
  DRIVE: 'Dr',
  LANE: 'Ln',
  COURT: 'Ct',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  BOULEVARD: 'Blvd',
}
function address(line, city, state = 'TN', zip = '', unit = '') {
  const placeholder =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNDETERMINED|UNDEFINED|UNINCORPORATED|NOT AVAILABLE|PENDING|UNAVAILABLE|UNNAMED|UNADDRESSED|TBD|TBA|NO ADDRESS|NOT ASSIGNED|NONE|NULL|INVALID|VACANT|TEST|NA|N\/A)\b/
  if (
    typeof line !== 'string' ||
    typeof city !== 'string' ||
    [line, city, unit].some((x) => placeholder.test(clean(x)))
  )
    throw invalidSourceRecord;
  let street = clean(line).replace(/\./g, '')
  const part = street.match(
    /^(\d+[A-Z]?) (?:#([A-Z0-9]+) )?(.+?)(?: (?:#|UNIT |APT |SUITE |STE )([A-Z0-9]+))?$/,
  )
  if (
    !part ||
    !/[1-9]/.test(part[1]) ||
    !/^[A-Z][A-Z '-]+$/.test(clean(city)) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw Error('Missing street number or city')
  if (part[2] && part[4]) throw Error('Multiple unit designators')
  const units = [part[2], part[4], clean(unit)].filter(Boolean)
  if (new Set(units).size > 1 || units.some((x) => !/^(?!0+$)[A-Z0-9]+$/.test(x)))
    throw Error('Conflicting unit')
  const words = part[3].split(' ')
  const dir = /^(?:N|E|W|S|NE|NW|SE|SW)$/
  const post = words.length > 2 && dir.test(words.at(-1)) ? words.pop() : null
  const type = suffix[words.pop()]
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  if (
    !type ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|LOT|UNIT|STE|SUITE|BLDG|AND|OR|BOX|\d+)\b/.test(name) ||
    words.some((s, i) => i > 0 && i < words.length - 1 && suffix[s])
  )
    throw invalidSourceRecord;
  const postal = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  if (zip && !postal) throw Error('Invalid ZIP')
  return {
    street_number: part[1],
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: units[0] || null,
    city_name: clean(city),
    state_code: state,
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
    route_number: null,
  }
}
function money(s) {
  if (typeof s !== 'string' || !/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s))
    throw Error('Invalid assessor currency')
  return Number(s.slice(1).replace(/,/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [capture] = input.captures.captures
  const request = capture?.request,
    q = request?.multiValueQueryString
  const id = /^(?:ParcelNo|GISLINK)='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    input.captures.captures.length !== 1 ||
    capture?.name !== 'parcel' ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    !id ||
    filter(id) !== q.where[0] ||
    Object.keys(q).sort().join() !== 'f,outFields,outSR,returnGeometry,where' ||
    q.f?.join() !== 'json' ||
    q.where.length !== 1 ||
    q.outFields?.join() !== '*' ||
    q.outSR?.join() !== '4326' ||
    q.returnGeometry?.join() !== 'true' ||
    !input.capture_documents?.parcel
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const rows = cards(data, id),
    p = rows[0]
  const site = { ...address(p.PropertyAddress, p.PropertyCity), county_name: 'Montgomery' }
  const unit = /^U-?([A-Z0-9]+)$/.exec(clean(p.Lot1))
  if (
    unit &&
    (unit[1] !== site.unit_identifier || (clean(p.Lot_Number) && clean(p.Lot_Number) !== unit[1]))
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  await emit('normalized_address', site)
  const use = clean(p.LandUseDesc)
  const residential = /\bRESIDENTIAL\b/.test(use)
  const property = {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type:
      p.VacantLand === 'Y'
        ? 'VacantLand'
        : site.unit_identifier
          ? 'Unit'
          : /^SINGLE FAMILY\b/.test(p.BldgTypeDesc) && rows.length === 1
            ? 'SingleFamily'
            : 'LandParcel',
  }
  if (residential) property.property_usage_type = 'Residential'
  else if (use.includes('COMMERCIAL')) property.property_usage_type = 'Commercial'
  else if (use.includes('INDUSTRIAL')) property.property_usage_type = 'Industrial'
  else if (use.includes('AGRICULTURAL')) property.property_usage_type = 'Agricultural'
  if (p.Subdivision && !/^(N\/A|NONE|UNKNOWN)$/.test(clean(p.Subdivision)))
    property.subdivision = clean(p.Subdivision)
  if (clean(p.Zoning)) property.zoning = [p.Zoning, p.Zoning2].map(clean).filter(Boolean).join(', ')
  if (rows.length === 1 && p.BldgId > 0) {
    if (/^TOWN HSE/.test(p.BldgTypeDesc)) property.structure_form = 'TownhouseRowhouse'
    if (p.YearBuilt > 0) property.property_structure_built_year = p.YearBuilt
    if (p.EffYearBuilt > 0) property.property_effective_built_year = p.EffYearBuilt
    if (p.NoUnits > 0) property.number_of_units = p.NoUnits
    if (residential && p.LivingArea > 0) property.livable_floor_area = String(p.LivingArea)
  }
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    section: null,
    township: null,
    range: null,
    block: clean(p.Block1) || null,
    lot: clean(p.Lot1) || clean(p.Lot_Number) || null,
  }
  if (p.XCoordinate && p.YCoordinate) {
    const latitude = Number(p.YCoordinate),
      longitude = Number(p.XCoordinate)
    if (!(latitude > 36 && latitude < 37 && longitude < -86 && longitude > -89))
      throw invalidSourceRecord;
    Object.assign(location, { latitude, longitude })
  }
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  const query = Object.entries(q)
    .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A'))
    .join('&')
  await emit('file', {
    name: 'Montgomery assessor parcel ' + p.ParcelNo,
    original_url: layer + '?' + query,
  })
  await link('property_has_file', 'property', 'file')
  // RecordYear belongs to this appraisal roll. It can precede billing, and
  // neither an annual bill nor monthly payments are present in the GIS record.
  const total = money(p.TotalImprovementValue),
    land = money(p.MktLandValue),
    market = money(p.MktAppraisedValue),
    assessed = money(p.AssessedValue)
  if (
    !Number.isInteger(p.RecordYear) ||
    p.RecordYear < 1900 ||
    p.RecordYear > 2100 ||
    !market ||
    land + total !== market ||
    money(p.BuildingValue) + money(p.MiscImprovementValue) !== total ||
    assessed > money(p.AppraisedValue)
  )
    throw Error('Missing year or inconsistent appraisal')
  const assessment = {
    tax_year: p.RecordYear,
    property_building_amount: total,
    property_land_amount: land,
    property_market_value_amount: market,
    property_assessed_value_amount: assessed,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
  if (money(p.AgUseValue) > 0) assessment.agricultural_valuation_amount = money(p.AgUseValue)
  await emit('tax', assessment)
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_file', 'tax', 'file')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
