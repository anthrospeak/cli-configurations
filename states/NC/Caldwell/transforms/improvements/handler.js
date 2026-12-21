const pin = (id) => typeof id === 'string' && /^(?!0{10})\d{10}$/.test(id)
// WPCOG's date2 is the reporting month, never a permit issue date.
const url =
  'https://services1.arcgis.com/HFXT3ZVvUhhNGNnw/arcgis/rest/services/Caldwell_2010to2024_Res/FeatureServer/1/query'
const keys =
  'USER_ISSUER,USER_PERMIT_,USER_PIN,USER_YEAR,USER_MONTH,date2,USER_TYPE,USER_RESTYPE,USER_STATUS'
const fields = (keys + ',USER_ADDRESS,USER_CITYZIP,USER_ZIP_CODE').split(',')
const validDate = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s
const number = (s) => typeof s === 'string' && /^\d{2,4}-\d{1,8}$/.test(s)
function reported(a) {
  const ms = a?.date2
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 253402214400000) return null
  const d = new Date(ms)
  const months =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(
      ' ',
    )
  if (
    d.getUTCDate() !== 1 ||
    d.getUTCFullYear() !== a.USER_YEAR ||
    months[d.getUTCMonth()] !== a.USER_MONTH
  )
    return null
  return d.toISOString().slice(0, 10)
}
function eligible(a) {
  return (
    a?.USER_ISSUER === 'CALDWELL' &&
    number(a.USER_PERMIT_) &&
    pin(a.USER_PIN) &&
    a.USER_TYPE === 'RESIDENTIAL' &&
    a.USER_RESTYPE === 'SF' &&
    a.USER_STATUS === 'NEW'
  )
}
function request(id, parcel, day) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [
        `USER_ISSUER='CALDWELL' AND USER_PERMIT_='${id}' AND USER_PIN='${parcel}' AND date2 >= DATE '${day}' AND date2 < DATE '${nextDay(day)}'`,
      ],
      outFields: [fields.join(',')],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function nextDay(day) {
  return new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
}
function exact(d, id, parcel, day) {
  const a = d?.features?.[0]?.attributes
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    eligible(a) &&
    a.USER_PERMIT_ === id &&
    a.USER_PIN === parcel &&
    reported(a) === day &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0]).replace(/%20/g, '+').replace(/'/g, '%27'),
      )
      .join('&')
  )
}
function matches(req, ...args) {
  const expected = request(...args),
    q = req?.multiValueQueryString,
    fields = expected.multiValueQueryString
  return (
    req?.method === 'GET' &&
    req.url === expected.url &&
    req.headers == null &&
    req.body == null &&
    req.json == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    )
  )
}
const clean = (v) => v?.trim().replace(/\s+/g, ' ').toUpperCase() || ''
const placeholder =
  /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL|UNAVAILABLE|BOX|VACANT|VARIOUS|MULTIPLE|NO ADDRESS|LOT|UNDEFINED|UNKN|ADDRESS|N A|NA)\b/
function writer(ctx, req, name) {
  const source = 'source_http_request_' + name
  let n = 0
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + ++n })
  const trace = (k, entity, field) =>
    ctx.map(name, ['features', 0, 'attributes', k], { entity, field })
  async function put(type, value, key = type) {
    await ctx.writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
    return key
  }
  async function begin() {
    await ctx.writeJson(source, req)
    await link(
      'source_http_request_has_source_document',
      source,
      ctx.input.capture_documents[name],
    )
  }
  return { link, put, trace, begin }
}
const suffixes = {
  ROAD: 'Rd',
  DRIVE: 'Dr',
  LANE: 'Ln',
  STREET: 'St',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  WAY: 'Way',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  AVENUE: 'Ave',
  PARKWAY: 'Pkwy',
  TERRACE: 'Ter',
  COVE: 'Cv',
  RIDGE: 'Rdg',
  POINT: 'Pt',
  LOOP: 'Loop',
  TRACE: 'Trce',
  CROSSING: 'Xing',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  SQUARE: 'Sq',
  HEIGHTS: 'Hts',
  VIEW: 'Vw',
  HILL: 'Hl',
  HILLS: 'Hls',
  BEND: 'Bnd',
  LANDING: 'Lndg',
  EXTENSION: 'Ext',
  PASS: 'Pass',
  GLEN: 'Gln',
  HOLLOW: 'Holw',
  CREEK: 'Crk',
}
const suffix = (s) =>
  suffixes[s] || Object.values(suffixes).find((x) => x.toUpperCase() === s)
const directions = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
}
const direction = (s) =>
  directions[s] || (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
function site(line, city, zip, apt) {
  if ([line, city, zip, apt].some((x) => x != null && typeof x !== 'string'))
    return null
  city = clean(city)
  zip = clean(zip)
  if (city && (!/^[A-Z][A-Z '-]*$/.test(city) || placeholder.test(city)))
    return null
  if (zip && !/^28\d{3}$/.test(zip)) return null
  const words = clean(line).split(' ')
  const number = words.shift()
  let unit = clean(apt).replace(/^(?:APT |UNIT |STE |SUITE |#)\s*/, '')
  if (
    /^(APT|UNIT|STE|SUITE|#)$/.test(words.at(-2)) ||
    /^#/.test(words.at(-1))
  ) {
    const inline = words.pop().replace(/^#/, '')
    if (/^(APT|UNIT|STE|SUITE|#)$/.test(words.at(-1))) words.pop()
    if (!inline || (unit && unit !== inline)) return null
    unit = inline
  }
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      placeholder.test(unit) ||
      /^0+$/.test(unit))
  )
    return null
  const post = direction(words.at(-1))
  if (post) words.pop()
  const type = suffix(words.pop())
  const pre = words.length > 1 ? direction(words[0]) : null
  if (pre) words.shift()
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !type ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    placeholder.test(name) ||
    /\b(AND|OR|PO BOX|APT|UNIT|STE|SUITE|BLDG|HWY|HIGHWAY|ROUTE)\b/.test(name)
  )
    return null
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Caldwell',
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type,
    unit_identifier: unit || null,
    route_number: null,
  }
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    c = archive?.captures
  if (
    !Array.isArray(c) ||
    c.length !== 1 ||
    c[0]?.name !== 'permit' ||
    !ctx.input.capture_documents?.permit
  )
    return ctx.block('UNSUPPORTED_ARCHIVE')
  const req = c[0].request,
    id = archive.request_identifier
  const match = /USER_PIN='(\d{10})' AND date2 >= DATE '(\d{4}-\d\d-01)'/.exec(
    req?.multiValueQueryString?.where?.[0],
  )
  const parcel = match?.[1],
    day = match?.[2]
  if (
    !number(id) ||
    !pin(parcel) ||
    !validDate(day) ||
    !matches(req, id, parcel, day) ||
    archive.sourceUrl !== href(req) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== parcel)
  )
    return ctx.reject('PERMIT_REQUEST_MISMATCH')
  const raw = await ctx.readCapture('permit')
  let d
  try {
    d = JSON.parse(raw)
  } catch {
    return ctx.reject('MALFORMED_CAPTURE')
  }
  if ([429, 502, 503, 504].includes(d?.error?.code))
    return ctx.retry('SERVICE_UNAVAILABLE')
  if (!exact(d, id, parcel, day)) return ctx.reject('INVALID_PERMIT')
  const a = d.features[0].attributes
  if (a.USER_ADDRESS == null || a.USER_ADDRESS === '')
    return ctx.skip('NO_PERMIT_SITE')
  if (a.USER_ZIP_CODE != null && !Number.isSafeInteger(a.USER_ZIP_CODE))
    return ctx.reject('INVALID_PERMIT_ZIP')
  const address = site(
    a.USER_ADDRESS,
    a.USER_CITYZIP,
    a.USER_ZIP_CODE == null ? null : String(a.USER_ZIP_CODE),
  )
  if (!address) return ctx.reject('INVALID_PERMIT_SITE')
  // NEW is a construction action. No daily issuance or completion evidence.
  const job = {
    permit_number: id,
    improvement_type: 'ResidentialConstruction',
    improvement_action: 'New',
    improvement_status: null,
    contractor_type: null,
    completion_date: null,
  }
  const { begin, link, put, trace } = writer(ctx, req, 'permit')
  await begin()
  trace('USER_PIN', 'parcel', 'parcel_identifier')
  trace('USER_PERMIT_', 'property_improvement', 'permit_number')
  trace('USER_TYPE', 'property_improvement', 'improvement_type')
  trace('USER_STATUS', 'property_improvement', 'improvement_action')
  for (const [field, value] of Object.entries(address))
    if (value && !['country_code', 'state_code', 'county_name'].includes(field))
      trace(
        { city_name: 'USER_CITYZIP', postal_code: 'USER_ZIP_CODE' }[field] ||
          'USER_ADDRESS',
        'normalized_address',
        field,
      )
  await put('property_improvement', job)
  await link(
    'parcel_has_property_improvement',
    await put('parcel', { parcel_identifier: parcel }),
    'property_improvement',
  )
  await link(
    'property_improvement_has_address',
    'property_improvement',
    await put('normalized_address', address),
  )
  await link(
    'property_improvement_has_file',
    'property_improvement',
    await put('file', {
      name: 'WPCOG residential permit ' + id + '.json',
      original_url: href(req),
    }),
  )
}
