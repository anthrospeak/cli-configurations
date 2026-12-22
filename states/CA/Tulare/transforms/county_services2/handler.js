// Tulare County GIS point-in-time composite, not the maintained NG911 layer.
const endpoint = 'https://services2.arcgis.com/bYBANhmQGwSSLC0l/ArcGIS/rest/services/t07_Addresses/FeatureServer/0/query'
const valid = (id) => typeof id === 'string' && /^(?!000-000-000|999-999-999)\d{3}-\d{3}-\d{3}$/.test(id)
function query(id) {
  if (!valid(id)) throw invalidSourceRecord;
  return {
    where: ["APN_Dash='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function supportedPlace(city, zip) {
  const zips = {
    VISALIA: ['93291', '93292', '93277'],
    TULARE: ['93274'],
    PORTERVILLE: ['93257', '93258'],
    DINUBA: ['93618'],
    EXETER: ['93221'],
    LINDSAY: ['93247'],
    WOODLAKE: ['93286'],
    SPRINGVILLE: ['93265'],
    FARMERSVILLE: ['93223'],
    OROSI: ['93647'],
    EARLIMART: ['93219'],
    STRATHMORE: ['93267'],
    'TERRA BELLA': ['93270'],
    'THREE RIVERS': ['93271'],
    PIXLEY: ['93256'],
    IVANHOE: ['93235'],
    CUTLER: ['93615'],
    TIPTON: ['93272'],
    KINGSBURG: ['93631'],
    GOSHEN: ['93227', '93291'],
    POPLAR: ['93257'],
    RICHGROVE: ['93261'],
    ALPAUGH: ['93201'],
    POSEY: ['93260'],
    'CALIFORNIA HOT SPRINGS': ['93207'],
    DUCOR: ['93218'],
    TRAVER: ['93673'],
    'LEMON COVE': ['93244'],
    REEDLEY: ['93654'],
    WOODVILLE: ['93257', '93274'],
    BADGER: ['93603'],
    SULTANA: ['93666'],
    'ORANGE COVE': ['93646'],
    DELANO: ['93215'],
    'CAMP NELSON': ['93208', '93265'],
    YETTEM: ['93670'],
    WAUKENA: ['93282'],
    CORCORAN: ['93212'],
    PONDEROSA: ['93265'],
    ALLENSWORTH: ['93219'],
  }
  return Object.hasOwn(zips, clean(city)) && zips[clean(city)].includes(zip)
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/
function street(text, separateUnit) {
  if (typeof text !== 'string' || (separateUnit != null && typeof separateUnit !== 'string'))
    throw Error('Invalid street or unit')
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)?.[1],
    separate = clean(separateUnit)
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate)
  )
    throw invalidSourceRecord;
  const unit = marker.exec(separate)?.[1] || separate || inline || null
  if (
    (inline && unit !== inline) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE|SPC|SPACE|BLDG|LOT)$/.test(unit)) ||
    invalid.test(line.replaceAll('.', '') + ' ' + separate)
  )
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes = {
    AVENUE: 'Ave',
    STREET: 'St',
    COURT: 'Ct',
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    ROAD: 'Rd',
    LANE: 'Ln',
    TRAIL: 'Trl',
    PARKWAY: 'Pkwy',
    HIGHWAY: 'Hwy',
    TERRACE: 'Ter',
  }
  const suffix =
    suffixes[words.at(-1)] ||
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg St Ter Trl Way Xing'
      .split(' ')
      .find((t) => t.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:BOX|P O|APT|UNIT|SUITE|STE|SPC|SPACE|BLDG|LOT|PARCEL|TRLR|FLOOR|N|S|W|E|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /^\d+ /.test(name) ||
    (!suffix && !/^(?:ROAD|AVENUE|HIGHWAY|HWY|STATE ROUTE) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}
function address(parts, city, zip) {
  if (!/^[A-Z][A-Z '-]+$/.test(city) || invalid.test(city) || !/^93\d{3}(?:-\d{4})?$/.test(zip))
    throw Error('Missing or invalid situs locality')
  return {
    ...parts,
    city_name: city,
    county_name: 'Tulare',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
}

function read(data, id) {
  if (data.error || data.exceededTransferLimit || data.geometryType !== 'esriGeometryPoint' ||
      data.spatialReference?.wkid !== 4326 || !Array.isArray(data.features) || data.features.length !== 1)
    throw invalidSourceRecord;
  const { attributes: a, geometry: p } = data.features[0]
  if (a.APN_Dash !== id || a.o_State !== 'CA' || !/^06107\d{10}$/.test(a.mm_Census) ||
      !supportedPlace(a.o_City, a.o_ZIP5) || !a.Vintage || !a.Authority ||
      ![a.Xdd_Long, a.Ydd_Lati, p?.x, p?.y].every(Number.isFinite) ||
      p.x < -119.60 || p.x > -117.95 || p.y < 35.78 || p.y > 36.76 ||
      Math.abs(p.x - a.Xdd_Long) > 0.00001 || Math.abs(p.y - a.Ydd_Lati) > 0.00001)
    throw invalidSourceRecord;
  return { a, site: address(street(a.o_Address), clean(a.o_City), a.o_ZIP5) }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  const id = /^APN_Dash='(\d{3}-\d{3}-\d{3})'$/.exec(q?.where?.[0])?.[1],
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req.method !== 'GET' ||
    req.body != null ||
    req.url !== endpoint ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
    (input.parcel_id != null && input.parcel_id !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id)
  )
    throw invalidSourceRecord;
  const { a, site } = read(JSON.parse(await readCapture('parcel')), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, data, relation = name, origin = 'property') {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, 'source_http_request')
    if (name !== 'property') await link(origin + '_has_' + relation, origin, name)
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )

  const use = clean(a.iLandUse)
  const kind = {
    'SF (VAC LOT)': 'VacantLand',
    'SF DU ON LOT': 'SingleFamily',
    'MOBIL HOME ON LOT': 'MobileHome',
    'MOBILE HOME ON LOT': 'MobileHome',
    'ESTATE HOME': 'MiscellaneousResidential',
  }
  await emit('property', {
    parcel_identifier: a.APN_Dash,
    property_legal_description_text: null,
    property_type: kind[use] || 'LandParcel',
    ...(kind[use] ? { property_usage_type: 'Residential' } : {}),
  })
  await emit('parcel', { parcel_identifier: a.APN_Dash })
  await emit('normalized_address', site, 'address')
  await emit('location', {
    longitude: a.Xdd_Long, latitude: a.Ydd_Lati,
    township: null, range: null, section: null, block: null, lot: null,
  })
  await emit('file', {
    name: 'Tulare County GIS t07 address composite, ' + a.Vintage + ' (' + a.Authority + ')',
    original_url: endpoint + '?' + Object.keys(expected)
      .map((k) => k + '=' + encodeURIComponent(expected[k][0]).replaceAll("'", "%27").replaceAll("*", "%2A")).join('&'),
    file_format: null,
  })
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
