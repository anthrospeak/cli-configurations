const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:NOT AVAILABLE|NO SITUS|UNDETERMINED|UNDEFINED|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO STREET|NO NAME|N\/?A|NOT APPLICABLE|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'Jefferson' } : {}),
    country_code: 'US',
  }
}

const service = 'https://eweb.jeffparish.net/arcgis/rest/services/JPFeatures2025/MapServer/'
function query(layer, where, fields) {
  return {
    url: service + layer + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: [layer === 8 ? 'true' : 'false'],
      ...(layer === 8 ? { outSR: ['4326'] } : {}),
      f: ['json'],
    },
  }
}
function parcelQuery(id) {
  if (typeof id !== 'string' || !/^[A-Z]{1,6}-[1-9]\d{0,8}[A-Z]?$/.test(id))
    throw invalidSourceRecord;
  return query(8, "SITE_ID='" + id + "'", '*')
}
// Follow the parcel and building keys within this map service only. Exclude utility accounts.
const addressQuery = (p) =>
  query(
    46,
    'PARCEL_GID=' + p.GDO_GID,
    'PARCEL_GID,DEV_SITE_ID,ADDRESS,STREET,PREDIR,STREET_NAME,ST_TYPE,SUFDIR,SUITE,FLOOR,AREA_NAME,ZIP,LATITUDE,LONGITUDE,BLDGNUM,BLDG_GID,ACTIVE_ADD,TYPE_ADD,FLOOD_ZONE',
  )
const buildingQuery = (a) =>
  query(
    2,
    'GDO_GID=' + a.BLDG_GID,
    'GDO_GID,DEV_SITE_ID,ADDRESS,STREET,BLDGNUM,NO_FLOORS,TOTAL_FLOOR_AREA,SCD',
  )
function one(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    !data.features[0].attributes
  )
    throw invalidSourceRecord;
  return data.features[0]
}
function parcel(data, id) {
  const f = one(data),
    p = f.attributes
  if (
    p.SITE_ID !== id ||
    !Number.isSafeInteger(p.GDO_GID) ||
    p.GDO_GID < 1 ||
    data.spatialReference?.wkid !== 4326 ||
    !f.geometry?.rings?.length
  )
    throw invalidSourceRecord;
  return p
}
function point(latitude, longitude) {
  if (
    !Number.isFinite(latitude) ||
    latitude < 29.15 ||
    latitude > 30.12 ||
    !Number.isFinite(longitude) ||
    longitude < -90.48 ||
    longitude > -89.84
  )
    throw invalidSourceRecord;
  return { latitude, longitude }
}
function situs(data, p) {
  const a = one(data).attributes
  if (
    a.PARCEL_GID !== p.GDO_GID ||
    a.DEV_SITE_ID !== p.SITE_ID ||
    !Object.hasOwn(a, 'SUITE') ||
    a.FLOOR != null ||
    /^(N|NO|INACTIVE|0)$/.test(clean(a.ACTIVE_ADD)) ||
    !a.STREET_NAME ||
    clean(a.STREET) !==
      [a.PREDIR, a.STREET_NAME, a.ST_TYPE, a.SUFDIR].map(clean).filter(Boolean).join(' ') ||
    !/^700\d\d$/.test(clean(a.ZIP)) ||
    !a.AREA_NAME ||
    !/^\d+[A-Z]?$/.test(clean(a.ADDRESS)) ||
    (a.BLDG_GID != null && (!Number.isSafeInteger(a.BLDG_GID) || a.BLDG_GID <= 0))
  )
    throw invalidSourceRecord;
  const site = address(a.ADDRESS + ' ' + a.STREET, clean(a.AREA_NAME), clean(a.ZIP), a.SUITE)
  if (site.street_name !== clean(a.STREET_NAME)) throw invalidSourceRecord;
  return { a, site, coords: point(a.LATITUDE, a.LONGITUDE) }
}
function building(data, a) {
  const b = one(data).attributes
  if (
    b.GDO_GID !== a.BLDG_GID ||
    b.DEV_SITE_ID !== a.DEV_SITE_ID ||
    b.BLDGNUM !== a.BLDGNUM ||
    clean(a.ADDRESS) !== clean(b.ADDRESS) ||
    clean(a.STREET) !== clean(b.STREET)
  )
    throw invalidSourceRecord;
  return b
}

function output({ input, writeRelationship, writeJson }) {
  const captures = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function verify(name, expected) {
    const req = captures.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString,
      want = expected.multiValueQueryString
    if (
      req?.method !== 'GET' ||
      req.url !== expected.url ||
      req.body != null ||
      !q ||
      Object.keys(q).length !== Object.keys(want).length ||
      Object.entries(want).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
    )
      throw Error('Unexpected request for ' + name)
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(type, data, name = type, source = 'parcel') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
    return name
  }
  return { captures, verify, emit, link }
}

async function mapPreparedRecord(ctx) {
  const { link, emit, verify, captures } = output(ctx)
  const data = JSON.parse(await ctx.readCapture('parcel'))
  const id = one(data).attributes.SITE_ID
  await verify('parcel', parcelQuery(id))
  const p = parcel(data, id)
  await verify('address', addressQuery(p))
  const { a, site, coords } = situs(JSON.parse(await ctx.readCapture('address')), p)
  if (captures.length !== (a.BLDG_GID ? 3 : 2)) throw invalidSourceRecord;
  let b
  if (a.BLDG_GID) {
    await verify('building', buildingQuery(a))
    b = building(JSON.parse(await ctx.readCapture('building')), a)
  }
  const property = {
    property_type: 'LandParcel',
    parcel_identifier: id,
    property_legal_description_text: null,
    subdivision: clean(p.SUBDIVISION) || null,
    zoning: clean(p.PRIMARY_ZONING) || null,
  }
  if (b) {
    property.build_status = 'Improved'
    if (b.SCD === 'STRUCT:BLDG:RES') property.property_usage_type = 'Residential'
    if (Number.isSafeInteger(b.TOTAL_FLOOR_AREA) && b.TOTAL_FLOOR_AREA >= 10)
      property.total_area = String(b.TOTAL_FLOOR_AREA)
  }
  await emit('property', property)
  if (b) await link('property_has_source_http_request', 'property', 'source_http_request_building')
  await emit('file', {
    name: 'Jefferson Parish GIS parcel',
    original_url: ctx.input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await emit('normalized_address', site, 'normalized_address', 'address')
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: null,
    range: null,
    section: null,
    block: clean(p.SQUARE) || null,
    lot: clean(p.LOT) || null,
    ...coords,
  })
  await link('location_has_source_http_request', 'location', 'source_http_request_address')
  await link('property_has_location', 'property', 'location')
  await emit('geometry', coords, 'geometry_point', 'address')
  await link('normalized_address_has_geometry', 'normalized_address', 'geometry_point')
  const rings = one(data).geometry.rings
  if (rings.length === 1) {
    const ring = rings[0]
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw invalidSourceRecord;
    await emit(
      'geometry',
      { polygon: ring.map(([lon, lat]) => point(lat, lon)) },
      'geometry_parcel',
    )
    await link('parcel_has_geometry', 'parcel', 'geometry_parcel')
  }
  if (Number.isSafeInteger(p.SFT) && p.SFT > 0) {
    await emit('lot', {
      lot_area_sqft: p.SFT,
      lot_type: p.SFT > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    await link('property_has_lot', 'property', 'lot')
  }
  if (Number.isSafeInteger(b?.NO_FLOORS) && b.NO_FLOORS > 0) {
    await emit(
      'structure',
      {
        number_of_stories: b.NO_FLOORS,
        architectural_style_type: null,
        attachment_type: null,
        exterior_wall_material_primary: null,
        exterior_wall_material_secondary: null,
        exterior_wall_condition: null,
        exterior_wall_insulation_type: null,
        flooring_material_primary: null,
        flooring_material_secondary: null,
        subfloor_material: null,
        flooring_condition: null,
        interior_wall_structure_material: null,
        interior_wall_surface_material_primary: null,
        interior_wall_surface_material_secondary: null,
        interior_wall_finish_primary: null,
        interior_wall_finish_secondary: null,
        interior_wall_condition: null,
        roof_covering_material: null,
        roof_underlayment_type: null,
        roof_structure_material: null,
        roof_design_type: null,
        roof_condition: null,
        roof_age_years: null,
        gutters_material: null,
        gutters_condition: null,
        roof_material_type: null,
        foundation_type: null,
        foundation_material: null,
        foundation_waterproofing: null,
        foundation_condition: null,
        ceiling_structure_material: null,
        ceiling_surface_material: null,
        ceiling_insulation_type: null,
        ceiling_height_average: null,
        ceiling_condition: null,
        exterior_door_material: null,
        interior_door_material: null,
        window_frame_material: null,
        window_glazing_type: null,
        window_operation_type: null,
        window_screen_material: null,
        primary_framing_material: null,
        secondary_framing_material: null,
        structural_damage_indicators: null,
      },
      'structure',
      'building',
    )
    await link('property_has_structure', 'property', 'structure')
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
