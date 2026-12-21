const valid = (id) =>
  typeof id === 'string' && /^(?!0{10})\d{10}[AB]?$/.test(id)
function check(ok, message) {
  if (!ok) throw Error(message)
}
const norm = (x) =>
  (x ?? '').trim().toUpperCase().replaceAll('.', '').replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  CRST: 'Crst',
  CREST: 'Crst',
  CV: 'Cv',
  COVE: 'Cv',
  DR: 'Dr',
  DRIVE: 'Dr',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  LN: 'Ln',
  LANE: 'Ln',
  LOOP: 'Loop',
  PASS: 'Pass',
  PATH: 'Path',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  PL: 'Pl',
  PLACE: 'Pl',
  PT: 'Pt',
  POINT: 'Pt',
  RD: 'Rd',
  ROAD: 'Rd',
  RUN: 'Run',
  ST: 'St',
  STREET: 'St',
  TER: 'Ter',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  TRL: 'Trl',
  WAY: 'Way',
  WALK: 'Walk',
  LANDING: 'Lndg',
  LNDG: 'Lndg',
  TRCE: 'Trce',
  TRACE: 'Trce',
  SQ: 'Sq',
  SQUARE: 'Sq',
  CROSSING: 'Xing',
  XING: 'Xing',
}
const invalid =
  /\b(?:VACANT|NO SITE|NAME UNKNOWN|PARCEL|NO NAME|NOT AVAILABLE|NOT ASSIGNED|NOT SET|NO ADDRESS|UNKNOWN|UNNAMED|UNASSIGNED|NONE|NULL|TBD|TBA|PENDING|NOT APPLICABLE|NA|N A|UNK|UNDEFINED|MULTIPLE|VARIOUS|MISSING|REDACTED|TEST|UNAVAILABLE|UNADDRESSED|X+)\b/
const direction = (s) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s)
function site(raw, city = null, zip = null) {
  const line = norm(raw)
  const unit = line.match(
    /,? (?:UNIT |APT |STE |SUITE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/,
  )
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    post = direction(words.at(-1)) ? words.pop() : null
  const type = suffix[words.pop()],
    pre = words.length > 1 && direction(words[0]) ? words.shift() : null
  const name = words.join(' ')
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^9{5,}/.test(number) &&
      type &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      !invalid.test(line) &&
      !/(?:\b(?:LOT|TRACT|BOX|UNIT|APT|SUITE|STE|BLDG|BUILDING|TRLR|ADDRESS)\b| \d+ )/.test(
        name,
      ) &&
      !/^0+$/.test(unit?.[1]) &&
      !words.some((v, i) => suffix[v] && /^\d/.test(words[i + 1])),
    'Unnumbered, incomplete or ambiguous property street',
  )
  if (city !== null || zip !== null)
    check(
      /^[A-Z][A-Z '-]+$/.test(city) &&
        !invalid.test(city) &&
        /^294\d\d$/.test(zip),
      'Invalid site locality',
    )
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Charleston',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

// Copyright 2026, County of Charleston, South Carolina. Charleston County Addresses.
// The county requires written approval before publishing data. Keep the data date and credit.
const url =
  'https://services.arcgis.com/jR9eNCjAkxwH2nLe/arcgis/rest/services/Charleston_County_Addresses/FeatureServer/0/query'
const query = (id) => ({
  where: ["PID='" + id + "'"],
  outFields: ['*'],
  outSR: ['4326'],
  returnGeometry: ['true'],
  f: ['json'],
})
function directional(s) {
  const name = norm(s)
  return (
    {
      NORTH: 'N',
      SOUTH: 'S',
      EAST: 'E',
      WEST: 'W',
      NORTHEAST: 'NE',
      NORTHWEST: 'NW',
      SOUTHEAST: 'SE',
      SOUTHWEST: 'SW',
    }[name] ||
    name ||
    null
  )
}
function point(data, id) {
  check(
    valid(id) &&
      !data.error &&
      !data.exceededTransferLimit &&
      data.features?.length === 1 &&
      data.geometryType === 'esriGeometryPoint' &&
      data.spatialReference?.wkid === 4326,
    'Expected one Charleston address point',
  )
  const { attributes: a, geometry: g } = data.features[0]
  check(
    a.PID === id &&
      a.COUNTY === 'CHARLESTON' &&
      a.COUNTRY === 'US' &&
      a.POSTAL_STATE === 'SC' &&
      [0, 2, 4].includes(a.ACTIVE_FLAG) &&
      !norm(a.ANOMALY),
    'Wrong parcel or inactive address',
  )
  check(
    Number.isFinite(g.x) &&
      Number.isFinite(g.y) &&
      g.x > -80.6 &&
      g.x < -79.2 &&
      g.y > 32.4 &&
      g.y < 33.3,
    'Invalid address coordinates',
  )
  const address = site(
    a.WHOLE_ADDRESS,
    norm(a.POSTAL_TOWN),
    String(a.POSTAL_CODE),
  )
  check(
    ![a.ST_PREMOD, a.ST_PRETYP, a.ST_PRESEP, a.ST_POSMOD].some(norm) &&
      address.street_number === norm(a.FULL_HOUSE_NUM) &&
      address.street_number === String(a.HOUSE_NUMBER) + norm(a.HOUSE_SUFFIX) &&
      address.street_name === norm(a.ST_NAME) &&
      address.street_suffix_type === suffix[norm(a.ST_POSTYP)] &&
      address.street_pre_directional_text === directional(a.ST_PREDIR) &&
      address.street_post_directional_text === directional(a.ST_POSDIR) &&
      address.unit_identifier === (norm(a.UNIT) || null) &&
      (!norm(a.UNIT_TYPE) || address.unit_identifier),
    'Conflicting street or unit fields',
  )
  const municipality = norm(a.INC_MUNI)
  if (municipality && municipality !== 'UNINCORPORATED') {
    check(
      !invalid.test(municipality) && /^[A-Z][A-Z '-]+$/.test(municipality),
      'Invalid municipality',
    )
    address.municipality_name = municipality
  }
  return { a, g, address }
}

function verify(c, url, args) {
  const r = c.request,
    q = r.multiValueQueryString
  check(
    r.method === 'GET' &&
      r.url === url &&
      r.body == null &&
      Object.keys(q).length === Object.keys(args).length &&
      Object.keys(args).every(
        (k) => JSON.stringify(q[k]) === JSON.stringify(args[k]),
      ),
    'Unexpected source request',
  )
}
function writer(ctx) {
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await ctx.writeJson(
      key,
      ctx.input.captures.captures.find((c) => c.name === name).request,
    )
    await link(
      'source_http_request_has_source_document',
      key,
      ctx.input.capture_documents[name],
    )
  }
  async function emit(type, value, name, key = type) {
    await ctx.writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + name,
    )
    return key
  }
  return { link, source, emit }
}

async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures,
    c = caps[0]
  check(
    caps.length === 1 && c.name === 'point',
    'Expected the address point capture',
  )
  const id = /^PID='(\d{10}[AB]?)'$/.exec(
    c.request.multiValueQueryString.where[0],
  )?.[1]
  verify(c, url, query(id))
  const { a, g, address } = point(JSON.parse(await ctx.readCapture(c.name)), id)
  const { source, emit, link } = writer(ctx)
  await source('point')
  const prop = {
    parcel_identifier: a.PID,
    property_legal_description_text: null,
    property_type:
      { 2: 'SingleFamily', 3: 'MobileHome', 5: 'MultipleFamily' }[
        a.BLDG_TYPE
      ] || 'LandParcel',
  }
  const usage = {
    2: 'Residential',
    3: 'Residential',
    4: 'Commercial',
    5: 'Residential',
    9: 'Industrial',
    10: 'Agricultural',
  }[a.BLDG_TYPE]
  if (usage) prop.property_usage_type = usage
  await emit('property', prop, 'point')
  for (const [type, label, value] of [
    ['parcel', 'parcel', { parcel_identifier: a.PID }],
    ['normalized_address', 'address', address],
    [
      'location',
      'location',
      {
        township: null,
        range: null,
        section: null,
        block: null,
        latitude: g.y,
        longitude: g.x,
      },
    ],
    [
      'file',
      'file',
      {
        name: 'Copyright 2026, County of Charleston, South Carolina. Charleston County Addresses, 2026-12-11',
        original_url:
          url +
          '?where=' +
          encodeURIComponent(query(id).where[0]).replaceAll("'", '%27') +
          '&outFields=%2A&outSR=4326&returnGeometry=true&f=json',
      },
    ],
  ])
    await link(
      'property_has_' + label,
      'property',
      await emit(type, value, 'point'),
    )
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
