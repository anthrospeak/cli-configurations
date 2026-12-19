const endpoint =
  'https://services.arcgis.com/yq3FgOI44hYHAFVZ/arcgis/rest/services/Active__Parcels_2/FeatureServer/32/query'
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{9}|9{9})\d{9}$/.test(id))
    throw Error('Expected 9-digit APN')
  return {
    where: ["APN='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}

const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/
function street(text, separateUnit) {
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)?.[1],
    separate = clean(separateUnit)
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate)
  )
    throw Error('Ambiguous unit')
  const unit = marker.exec(separate)?.[1] || separate || inline || null
  if (
    (inline && unit !== inline) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE|SPC|SPACE|BLDG|LOT)$/.test(unit)) ||
    invalid.test(line.replaceAll('.', '') + ' ' + separate)
  )
    throw Error('Conflicting or invalid situs')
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
    throw Error('Missing or ambiguous street')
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
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw Error('Expected one complete San Mateo parcel in WGS84')
  const feature = data.features[0],
    r = feature.attributes
  if (!id || r.APN !== id || !Number.isSafeInteger(r.OBJECTID) || r.OBJECTID <= 0)
    throw Error('Conflicting San Mateo parcel')
  return feature
}
function site(r) {
  return {
    ...street(r.SITUS_ADDR),
    county_name: 'San Mateo',
    state_code: 'CA',
    country_code: 'US',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function point(longitude, latitude) {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 37.09 ||
    latitude > 37.72 ||
    longitude < -122.55 ||
    longitude > -122.09
  )
    throw Error('Bad San Mateo coordinates')
  return { longitude, latitude }
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  const id = /^APN='(\d{9})'$/.exec(q?.where?.[0])?.[1],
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
    throw Error('Conflicting San Mateo request')
  const feature = parcel(JSON.parse(await readCapture('parcel')), id),
    r = feature.attributes,
    address = site(r)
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

  await emit('property', {
    parcel_identifier: r.APN,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await emit('parcel', { parcel_identifier: r.APN })
  await emit('normalized_address', address, 'address')
  const rings = feature.geometry?.rings
  if (!Array.isArray(rings) || !rings.length) throw Error('Missing parcel boundary')
  // The schema cannot express holes or multipart features. Keep those geometries in the source.
  if (rings.length === 1) {
    const ring = rings[0]
    if (
      ring.length < 4 ||
      ring[0][0] !== ring[ring.length - 1][0] ||
      ring[0][1] !== ring[ring.length - 1][1]
    )
      throw Error('Invalid polygon')
    await emit('geometry', { polygon: ring.map(([x, y]) => point(x, y)) }, 'geometry', 'parcel')
  }

  await emit('location', {
    ...point(feature.centroid.x, feature.centroid.y),
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  })
}
