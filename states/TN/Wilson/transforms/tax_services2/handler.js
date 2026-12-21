const layer =
  'https://services2.arcgis.com/0lW6bjFI0RIjy5uB/arcgis/rest/services/Wilson_Parcels/FeatureServer/0/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelId = /^095(?!000)\d{3}[ A-Z] [ A-Z] \d{5}$/
const query = (id) => "GISLINK = '" + id + "'"
function parcel(data, id) {
  if (
    typeof id !== 'string' ||
    !parcelId.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1
  )
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (
    p?.GISLINK !== id ||
    p.COUNTY_ID !== 95 ||
    p.GISLINK_1 !== id ||
    clean(p.GISLINK2) ||
    clean(p.GROUP_LETT) !== clean(p.GP) ||
    p.PARCELWP_1 !== p.PARCELWP ||
    clean(p.SI) ||
    p.UNLISTOWN !== 'N' ||
    p.UNLISTJAN1 !== 'N' ||
    p.COUNTY !== 'WILSON' ||
    p.JUR !== '095' ||
    p.PARID !== id.slice(3) + ' 000' ||
    p.PARCELID !== '095 ' + p.PARID + ' ' + p.TAXYR ||
    clean(p.CMAP) !== id.slice(3, 7).trim() || // MAP can name the base sheet alone. An explicit suffix must agree.
    ![clean(p.CMAP), id.slice(3, 6)].includes(clean(p.MAP)) ||
    clean(p.ID) !== clean([p.CMAP, p.GP, p.PARCELWP].join(' ')) ||
    clean(p.GP) !== id[8].trim() ||
    p.PARCEL !== id.slice(-5) ||
    p.PARCELWP !== id.slice(-5, -2) + '.' + id.slice(-2) ||
    !Number.isInteger(p.TAXYR) ||
    p.TAXYR < 1900 ||
    p.TAXYR > new Date().getUTCFullYear() + 1
  )
    throw invalidSourceRecord;
  if (
    !/^[1-9]\d*[A-Z]?$/.test(clean(p.ST_NUM)) ||
    !clean(p.STREET) ||
    /^9{5,}/.test(clean(p.ST_NUM)) ||
    /\b(?:REDACTED|UNLOCATED|MULTIPLE|VARIOUS|NONAME|NO NAME|NO STREET|X+|NOT PROVIDED)\b/.test(
      clean(p.STREET),
    ) ||
    clean(p.ADDRESS) !== clean(p.STREET) + ' ' + clean(p.ST_NUM) ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|TBA|UNNAMED|VACANT|NO ADDRESS|NOT ASSIGNED|N\/A|INVALID|TEST|UNDETERMINED|UNADDRESSED|NA|UNDEFINED|NOT AVAILABLE|PLACEHOLDER|TBC|PENDING|UNDEVELOPED)\b/.test(
      clean(p.STREET),
    )
  )
    throw invalidSourceRecord;
  return p
}
function assessment(p) {
  if (
    ![p.IMPVAL, p.LANDVAL, p.APPRAISAL].every((n) => Number.isFinite(n) && n >= 0) ||
    p.APPRAISAL !== p.IMPVAL + p.LANDVAL
  )
    throw Error('Incomplete or conflicting appraisal')
  return {
    tax_year: p.TAXYR,
    property_land_amount: p.LANDVAL,
    property_building_amount: p.IMPVAL,
    property_market_value_amount: p.APPRAISAL,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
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
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BLDG|AND|OR|LOT|BOX|NONE|TBD|UNKNOWN|UNASSIGNED|NULL|VACANT|NO ADDRESS)\b/.test(
      name,
    ) ||
    (type !== 'Hwy' && /\b\d+\b/.test(name)) ||
    /^(?:0+|NONE|UNKNOWN|TBD|NULL|TBA|UNASSIGNED|UNIT|APT|SUITE|STE|BLDG)$/.test(unit?.[1]) ||
    (words.length > 1 && words.slice(0, -1).some((w) => suffix[w])) ||
    words.some((w) => /^(?:N|S|E|W|NW|NE|SE|SW)$/.test(w))
  )
    throw invalidSourceRecord;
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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c] = input.captures.captures
  const q = c?.request.multiValueQueryString
  const where = q?.where?.[0]
  const id = /^GISLINK = '([^']+)'$/.exec(where)?.[1]
  if (
    input.captures.captures.length !== 1 ||
    c.name !== 'cama' ||
    c.request.url !== layer ||
    c.request.method !== 'GET' ||
    c.request.body != null ||
    !id ||
    Object.keys(q).sort().join() !== 'f,outFields,outSR,returnGeometry,where' ||
    q.f?.join() !== 'json' ||
    q.returnGeometry?.join() !== 'true' || q.outSR?.join() !== '4326' ||
    q.outFields?.join() !== '*' ||
    q.where.length !== 1 ||
    where !== query(id) ||
    !input.capture_documents?.cama
  )
    throw invalidSourceRecord;
  const p = parcel(JSON.parse(await readCapture('cama')), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.cama,
  )
  // STATE and ZIP describe MAILADDR. The situs has only a city code, not a city name.
  const site = { ...address(clean(p.ST_NUM), clean(p.STREET)), county_name: 'Wilson' }
  await emit('normalized_address', site)
  const property = {
    parcel_identifier: p.GISLINK,
    property_legal_description_text: null,
    property_type:
      {
        '01 SINGLE FAMILY': 'SingleFamily',
        '02 DUPLEX': 'Duplex',
        '40 WAREHOUSE': 'Building',
        '50 MANUFACTURED': 'ManufacturedHome',
      }[clean(p.IMP)] || 'LandParcel',
  }
  if (property.property_type === 'Duplex')
    Object.assign(property, {
      structure_form: 'Duplex',
      number_of_units: 2,
      number_of_units_type: 'Two',
    })
  const usage = {
    '00 RESIDENTIAL': 'Residential',
    '08 COMMERCIAL': 'Commercial',
    '11 AGRICULTURAL': 'Agricultural',
    '09 INDUSTRIAL': 'Industrial',
  }
  if (clean(p.PT) === '05 RELIGIOUS' && /\bCHURCH\b/.test(clean(p.OWNER)))
    property.property_usage_type = 'Church'
  if (usage[clean(p.PT)]) property.property_usage_type = usage[clean(p.PT)]
  for (const [field, key] of [
    ['YRBLT', 'property_structure_built_year'],
    ['EFFYRBLT', 'property_effective_built_year'],
  ]) {
    if (Number.isInteger(p[field]) && p[field] >= 1700 && p[field] <= p.TAXYR)
      property[key] = p[field]
  }
  if (p.BLDGS > 0) property.build_status = 'Improved'
  if (
    ['SingleFamily', 'Duplex', 'ManufacturedHome'].includes(property.property_type) &&
    p.SFLA > 0 &&
    Number.isSafeInteger(p.SFLA)
  )
    property.livable_floor_area = String(p.SFLA)
  if (clean(p.SUBDIV)) property.subdivision = p.SUBDIV.trim()
  if (clean(p.ZONING)) property.zoning = p.ZONING.trim()
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const place = {
    township: null,
    range: null,
    section: null,
    block: clean(p.BLOCK) || null,
    lot: clean(p.LOT) || null,
  }
  if (p.LATITUDE > 35.94 && p.LATITUDE < 36.39 && p.LONGITUDE > -86.61 && p.LONGITUDE < -85.99)
    Object.assign(place, { latitude: p.LATITUDE, longitude: p.LONGITUDE })
  await emit('location', place)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Wilson County GIS, Wilson Parcels',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('tax', assessment(p))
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
