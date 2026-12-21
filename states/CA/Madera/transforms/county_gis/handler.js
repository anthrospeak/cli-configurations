const endpoint =
  'https://gis.maderacounty.com/server/rest/services/CountyParcels/FeatureServer/0/query'
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{12}|9{12})\d{12}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["ASMT='" + id + "'"],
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
    county_name: 'Madera',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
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
    throw invalidSourceRecord;
  const feature = data.features[0],
    r = feature.attributes
  if (
    r.ASMT !== id ||
    [r.Book, r.Page, r.Pcl].some((v) => typeof v !== 'string' || !/^\d{3}$/.test(v)) ||
    r.Parcel !== [r.Book, r.Page, r.Pcl].join('-') ||
    !id.startsWith(r.Book + r.Page + r.Pcl)
  )
    throw invalidSourceRecord;
  return feature
}
function site(r) {
  const place = /^([A-Z][A-Z '-]+) CA (93\d{3}(?:-\d{4})?)$/.exec(clean(r.SitusCity))
  if (!place) throw Error('Missing Madera situs city or ZIP')
  return address(street(r.Situs), place[1], place[2])
}
function point(longitude, latitude) {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 36.74 ||
    latitude > 37.8 ||
    longitude < -120.56 ||
    longitude > -119.0
  )
    throw invalidSourceRecord;
  return { longitude, latitude }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  const id = /^ASMT='(\d{12})'$/.exec(q?.where?.[0])?.[1],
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

  const legal = r.Descr?.trim() || null
  const subdivision = /^([A-Z][A-Z '-]+?) (?:TR \d+|LOT \d+)/.exec(clean(legal))?.[1]
  await emit('property', {
    parcel_identifier: r.ASMT,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    ...(subdivision ? { subdivision } : {}),
  })
  await emit('parcel', { parcel_identifier: r.ASMT })
  await emit('normalized_address', address, 'address')
  const rings = feature.geometry?.rings
  if (!Array.isArray(rings) || !rings.length) throw invalidSourceRecord;
  // The schema cannot express holes or multipart features. Keep those geometries in the source.
  if (rings.length === 1) {
    const ring = rings[0]
    if (
      ring.length < 4 ||
      ring[0][0] !== ring[ring.length - 1][0] ||
      ring[0][1] !== ring[ring.length - 1][1]
    )
      throw invalidSourceRecord;
    await emit('geometry', { polygon: ring.map(([x, y]) => point(x, y)) }, 'geometry', 'parcel')
  }

  const desc = clean(legal)
  await emit('location', {
    ...point(feature.centroid.x, feature.centroid.y),
    township: null,
    range: null,
    section: /\bSEC (\d+)\b/.exec(desc)?.[1] || null,
    block: /\b(?:BLK|BLOCK) ([A-Z0-9]+)\b/.exec(desc)?.[1] || null,
    lot: /\bLOT ([A-Z0-9]+)\b/.exec(desc)?.[1] || null,
  })
  const acres = r.Acres
  if (acres != null && (!Number.isFinite(acres) || acres < 0)) throw Error('Invalid parcel acreage')
  if (acres)
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })

  // CountyParcels does not give the assessment year or the components of the non-land balance.
  if (r.Land != null || r.Total != null) {
    if (
      [r.Land, r.Total].some((v) => v != null && (!Number.isFinite(v) || v < 0)) ||
      (r.Total != null && r.Land > r.Total)
    )
      throw Error('Inconsistent assessed values')
    await emit('tax', {
      tax_year: null,
      property_land_amount: r.Land ?? null,
      ...(r.Total != null ? { property_assessed_value_amount: r.Total } : {}),
      property_building_amount: null,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    })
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
