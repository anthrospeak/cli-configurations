const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNK|UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IN (4[67]\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    bad.test(place[1]) ||
    /\b(?:UNK|UNKNOWN|TBD|TBA|UNASSIGNED|NONE|NULL|UNAVAILABLE|NOT ASSIGNED|REDACTED)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (/^(?:APT|STE|UNIT|SUITE|BLDG|FLOOR)$/.test(unit)) throw invalidSourceRecord;
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 1 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    WY: 'Way',
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  // A one-word street may be published without a suffix. Leave it absent.
  const end = words.length > 1 ? words.pop() : null,
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (end !== null && !suffix) ||
    !/[A-Z]{2}/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNK|UNKNOWN|VACANT|DUMMY|TEST|WITHHELD|MISSING|ADDRESS|UNNAMED|VARIOUS|UNDEVELOPED|PARCEL|LAND|LOT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO (?:NAME|STREET|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE)|UNAVAILABLE|UNDETERMINED|UNSPECIFIED|NOT FOUND|TBA|NOT APPLICABLE|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Madison',
    country_code: 'US',
    route_number: null,
  }
}
// Indiana GIS Data Harvest Program, Parcel Boundaries of Indiana 2025.
const layer =
  'https://gisdata.in.gov/server/rest/services/Hosted/Parcel_Boundaries_of_Indiana_2025/FeatureServer/0/query'
function paramsFor(id) {
  if (typeof id !== 'string' || !/^48-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["county_fips='18095' AND parcel_id='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function verify(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (
    a.county_fips !== '18095' ||
    a.county_id !== '48' ||
    a.source_originator !== 'Madison County' ||
    (a.tax_county && a.tax_county !== 'MADISON COUNTY') ||
    a.parcel_id !== id ||
    a.state_parcel_id !== id.replace(/[.-]/g, '') ||
    a.dlgf_prop_address_state !== 'IN' ||
    (a.prop_state != null && a.prop_state !== 'IN') ||
    !Number.isFinite(a.latitude) ||
    !Number.isFinite(a.longitude) ||
    a.latitude < 39.93 ||
    a.latitude > 40.39 ||
    a.longitude < -85.88 ||
    a.longitude > -85.56
  )
    throw invalidSourceRecord;
  if (
    !/^\d+$/.test(a.source_featureid) ||
    a.local_id !== 'PCL ' + a.state_parcel_id ||
    a.nguid !== 'urn:emergency:uid:gis:PCL:' + a.state_parcel_id + ':co.madison.in.us'
  )
    throw Error('Conflicting Madison local ID')
  // Madison supplies the property block even on rows with no DLGF class or street.
  const parse = (street, city, zip) =>
    address(
      clean(street).toUpperCase(),
      '',
      clean(city).toUpperCase() + ' IN ' + clean(zip).replace(/-0000$/, ''),
    )
  const site = parse(a.prop_add, a.prop_city, a.prop_zip)
  if ([a.dlgf_prop_address, a.dlgf_prop_address_city, a.dlgf_prop_address_zip].some(clean)) {
    const other = parse(a.dlgf_prop_address, a.dlgf_prop_address_city, a.dlgf_prop_address_zip)
    if (
      Object.keys(site).some((k) => site[k] !== other[k] && k !== 'plus_four_postal_code') ||
      (site.plus_four_postal_code &&
        other.plus_four_postal_code &&
        site.plus_four_postal_code !== other.plus_four_postal_code)
    )
      throw invalidSourceRecord;
    site.plus_four_postal_code ||= other.plus_four_postal_code
  }
  const classes = { 500: 'LandParcel', 510: 'SingleFamily', 511: 'SingleFamily', 550: 'Condominium' }
  // An unclassified boundary identifies land, without any assertion of vacancy or usage.
  const type =
    a.dlgf_prop_class_code == null
      ? 'LandParcel'
      : Object.hasOwn(classes, a.dlgf_prop_class_code) && classes[a.dlgf_prop_class_code]
  if (!type || (type === 'Condominium' && !site.unit_identifier))
    throw invalidSourceRecord;
  const rings = data.features[0].geometry?.rings
  if (
    (data.spatialReference?.latestWkid ?? data.spatialReference?.wkid) !== 4326 ||
    !Array.isArray(rings) ||
    rings.length !== 1 ||
    rings[0].length < 4 ||
    rings[0].some(
      (v) =>
        !Array.isArray(v) ||
        v.length !== 2 ||
        !v.every(Number.isFinite) ||
        v[0] < -85.88 ||
        v[0] > -85.56 ||
        v[1] < 39.93 ||
        v[1] > 40.39,
    ) ||
    new Set(rings[0].map((v) => v.join(','))).size < 3 ||
    rings[0][0].join(',') !== rings[0].at(-1).join(',')
  )
    throw invalidSourceRecord;
  return { a, site, type, polygon: rings[0].map(([longitude, latitude]) => ({ latitude, longitude })) }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [cap] = input.captures.captures
  const data = JSON.parse(readCaptureBytes('parcel').toString())
  const id = data.features?.[0]?.attributes?.parcel_id
  const expected = paramsFor(id),
    req = cap?.request,
    q = req?.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    cap.name !== 'parcel' ||
    req?.url !== layer ||
    req.method !== 'GET' ||
    req.body != null ||
    !q ||
    Object.keys(q).length !== 5 ||
    Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(q[k]))
  )
    throw invalidSourceRecord;
  const { a, site, type, polygon } = verify(data, id)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(key, obj, edge = key) {
    await writeJson(key, obj)
    await link(key + '_has_source_http_request', key, 'source_http_request')
    if (key !== 'property') await link('property_has_' + edge, 'property', key)
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: type,
    ...(a.dlgf_prop_class_code != null ? { property_usage_type: 'Residential' } : {}),
    ...(String(a.dlgf_prop_class_code) === '500' ? { build_status: 'VacantLand' } : {}),
  })
  await emit('parcel', { parcel_identifier: id })
  await emit('normalized_address', site, 'address')
  await emit('location', {
    township: null,
    range: null,
    section: null,
    block: null,
    latitude: a.latitude,
    longitude: a.longitude,
  })
  await writeJson('geometry', { polygon, latitude: a.latitude, longitude: a.longitude })
  await link('geometry_has_source_http_request', 'geometry', 'source_http_request')
  await link('parcel_has_geometry', 'parcel', 'geometry')
  await emit('file', {
    name: 'Indiana GIS Data Harvest Program, Madison parcels 2025',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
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
