const upper = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const dirs = /^(N|E|S|W|NE|NW|SE|SW)$/
const suffixes = {
  ST: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  BLVD: 'Blvd',
  RD: 'Rd',
  WAY: 'Way',
  CT: 'Ct',
  DR: 'Dr',
  PL: 'Pl',
  LN: 'Ln',
  LOOP: 'Loop',
  TER: 'Ter',
  PKWY: 'Pkwy',
  CIR: 'Cir',
  HWY: 'Hwy',
  TRL: 'Trl',
  PLZ: 'Plz',
  PATH: 'Path',
  SQ: 'Sq',
  ALY: 'Aly',
}
function address(line, city, zip, sub = '') {
  const raw = upper(line)
  const parts = /^([1-9]\d{0,5}[A-Z]?) (.+?) (\w+)(?: (?:UNIT |APT |STE |# ?)([A-Z\d-]+))?$/.exec(raw)
  if (!parts || !Object.hasOwn(suffixes, parts[3]))
    throw Error('Unrecognized Clark site street or number')
  const words = parts[2].split(' ')
  const dir = dirs.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  const unit = upper(sub).replace(/^(?:UNIT |APT |STE |# ?)/, '')
  if (
    (parts[4] && unit && parts[4] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    [parts[4], unit].some((v) => v && /^(?:N\/A|NONE|UNKNOWN|NULL|TBD|0+)$/.test(v))
  )
    throw invalidSourceRecord;
  const town = upper(city),
    postal = upper(zip)
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    words.some((w) => dirs.test(w)) ||
    /\b(?:UNKNOWN|NULL|TBD|NONE|UNASSIGNED|UNNAMED|UNIT|APT|STE|VACANT|MULTIPLE|NO ADDRESS|UNAVAILABLE)\b/.test(
      name + ' ' + town,
    ) ||
    (town && !/^[A-Z][A-Z '-]*$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  return {
    street_number: parts[1],
    street_pre_directional_text: dir,
    street_name: name,
    street_suffix_type: suffixes[parts[3]],
    street_post_directional_text: null,
    unit_identifier: parts[4] || unit || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Clark',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.slice(-4) && postal.length > 5 ? postal.slice(-4) : null,
  }
}
// WaTech Current Parcels. COUNTY_NM uses the coded domain 11 = Clark.
const url =
  'https://services.arcgis.com/jsIt88o09Q0r1j8h/ArcGIS/rest/services/Current_Parcels/FeatureServer/0/query'
function query(id) {
  return {
    where: ["FIPS_NR='011' AND PARCEL_ID_NR='011-" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(a, id) {
  if (
    a.FIPS_NR !== '011' ||
    a.COUNTY_NM !== '11' ||
    a.PARCEL_ID_NR !== '011-' + id ||
    a.ORIG_PARCEL_ID !== id ||
    (a.DATA_LINK &&
      a.DATA_LINK !== 'https://gis.clark.wa.gov/gishome/property/?pid=FindSN&account=' + id)
  )
    throw invalidSourceRecord;
  return address(a.SITUS_ADDRESS, a.SITUS_CITY_NM, a.SITUS_ZIP_NR, a.SUB_ADDRESS)
}
function record(data, id) {
  if (
    !/^[1-9]\d{0,8}$/.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const site = parcel(a, id)
  return { a, site }
}
function evidence(input, id) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString,
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'account' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    throw invalidSourceRecord;
  const encoded = Object.entries(expected)
    .map(
      ([name, [value]]) =>
        name + '=' + encodeURIComponent(value).replaceAll("'", '%27').replaceAll('%20', '+'),
    )
    .join('&')
  if (input.captures.sourceUrl !== url + (url.endsWith('/property') ? '/' : '') + '?' + encoded)
    throw invalidSourceRecord;
  return req
}
function writers({ input, writeJson, writeRelationship }, req) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  async function base(property, site, label) {
    await writeJson('source_http_request', req)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.account,
    )
    await emit('property', property)
    await emit('normalized_address', site)
    await link('property_has_address', 'property', 'normalized_address')
    await emit('file', {
      name: label + ' ' + property.parcel_identifier,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    })
    await link('property_has_file', 'property', 'file')
  }
  return { base, link, emit }
}
async function location(data, emit, link, legal = '') {
  const { x, y } = data.features[0].centroid || {}
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x <= -124 ||
    x >= -121 ||
    y <= 45 ||
    y >= 46.5
  )
    throw Error('Missing or invalid Clark centroid')
  const lotBlock = /\bLOT (\w+) (?:BLK|BLOCK) (\w+)$/.exec(upper(legal))
  await emit('location', {
    longitude: x,
    latitude: y,
    section: null,
    township: null,
    range: null,
    block: lotBlock?.[2] || null,
    lot: lotBlock?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
}
async function boundary(data, emit, link) {
  const rings = data.features[0].geometry?.rings
  // Only a simple polygon can be represented without dropping holes or islands.
  if (!rings || rings.length !== 1) return
  const polygon = rings[0].map(([longitude, latitude]) => ({ longitude, latitude }))
  if (
    data.spatialReference?.wkid !== 4326 ||
    polygon.length < 4 ||
    JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)) ||
    polygon.some(
      (p) => !(p.latitude > 45 && p.latitude < 46.5 && p.longitude > -124 && p.longitude < -121),
    )
  )
    throw invalidSourceRecord;
  await emit('geometry', { polygon })
  await link('parcel_has_geometry', 'parcel', 'geometry')
}
async function mapPreparedRecord(ctx) {
  const data = JSON.parse(await ctx.readCapture('account'))
  const id = data.features?.[0]?.attributes?.ORIG_PARCEL_ID
  const { a, site } = record(data, id)
  const { base, link, emit } = writers(ctx, evidence(ctx.input, id))
  const property = {
    parcel_identifier: a.ORIG_PARCEL_ID,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if ([11, 12, 13, 14].includes(a.LANDUSE_CD)) property.property_usage_type = 'Residential'
  if ([53, 59].includes(a.LANDUSE_CD)) property.property_usage_type = 'Commercial'
  if (a.LANDUSE_CD === 14) property.ownership_estate_type = 'Condominium'
  await base(property, site, 'Washington State Current Parcels')
  await emit('parcel', { parcel_identifier: a.ORIG_PARCEL_ID })
  await link('property_has_parcel', 'property', 'parcel')
  await location(data, emit, link)
  await boundary(data, emit, link)
  if (a.DATA_LINK) {
    await emit(
      'file',
      { name: 'Clark County property information', original_url: a.DATA_LINK },
      'file_assessor',
    )
    await link('property_has_file', 'property', 'file_assessor')
  }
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
