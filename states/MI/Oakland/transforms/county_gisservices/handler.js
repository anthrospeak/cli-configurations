const url = 'https://gisservices.oakgov.com/arcgis/rest/services/Enterprise/EnterpriseOpenParcelDataMapService/MapServer/1/query'
const valid = id => typeof id === 'string' && /^(?!0{10}$|9{10}$)\d{10}$/.test(id)
function query(id) {
  return { where: ["PIN='" + id + "'"], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] }
}

const clean = s => typeof s === 'string' ? s.trim().toUpperCase().replace(/\s+/g, ' ') : ''
const placeholder = /\b(?:UNKNOWN|UNK|TBD|TBA|UNNAMED|UNASSIGNED|UNAVAILABLE|UNDEFINED|UNDETERMINED|NONE|NULL|NA|N\/A|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NOT PROVIDED|NO NAME|NO STREET|VACANT|PENDING|ADDRESS|SITUS|PLACEHOLDER|MULTIPLE|VARIOUS|TEST|REDACTED|WITHHELD|P ?O BOX)\b/
function site(a) {
  const city = clean(a.SITECITY)
  const line = clean(a.SITEADDRESS)
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || placeholder.test(line) || placeholder.test(city) || !/^[A-Z][A-Z '-]+$/.test(city) ||
      /\b(?:APT|UNIT|SUITE|STE|BLDG|LOT|BOX|FLOOR|RM)\b/.test(m[2]) || /^0+$/.test(m[3]) ||
      clean(a.SITESTATE) !== 'MI' || typeof a.SITEZIP5 !== 'string' || !/^48\d{3}$/.test(a.SITEZIP5))
    throw invalidSourceRecord;
  const parts = m[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const suffix = 'St Ave Rd Dr Ct Blvd Ln Cir Way Trl Pkwy Pl Hwy Ter Sq Loop Cv Path Run Park Walk Trce Grv Crk Gln Cmn Hts Holw Lk Lks Pt Rdg Row Xing Mews Aly Bnd Ct Plz Vw'.split(' ')
    .find(x => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const street = parts.join(' ')
  if (!/[A-Z]/.test(street) || parts.some(p => dir.test(p)) ||
      /\b\d+\b/.test(street) && !/^\d+ MILE$/.test(street) || (!suffix && /\d$/.test(street)))
    throw invalidSourceRecord;
  const municipality = /^(?:CITY|VILLAGE|(?:CHARTER )?TOWNSHIP) OF ([A-Z][A-Z '-]+)$/.exec(clean(a.CVTTAXDESCRIPTION))
  return {
    country_code: 'US', county_name: 'Oakland', state_code: clean(a.SITESTATE),
    city_name: city, postal_code: a.SITEZIP5, plus_four_postal_code: null,
    ...(municipality && !placeholder.test(municipality[1]) && { municipality_name: municipality[1] }),
    street_number: m[1], street_pre_directional_text: pre, street_name: street,
    street_suffix_type: suffix || null, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null,
  }
}

function parcel(data, id) {
  const feature = data.features?.[0]
  const a = feature?.attributes
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || a?.PIN !== id || a.KEYPIN !== id)
    throw invalidSourceRecord;
  const address = site(a)
  const rings = feature.geometry?.rings
  if (data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      !Array.isArray(rings) || rings.length !== 1 || !Array.isArray(rings[0]) || rings[0].length < 4 ||
      rings[0].some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) ||
        p[0] < -83.9 || p[0] > -83 || p[1] < 42.4 || p[1] > 43.0) ||
      rings[0][0].join() !== rings[0].at(-1).join() || new Set(rings[0].map(p => p.join())).size < 3)
    throw invalidSourceRecord;
  for (const k of ['NUM_BEDS', 'NUM_BATHS', 'LIVING_AREA_SQFT']) {
    if (a[k] != null && (!Number.isSafeInteger(a[k]) || a[k] < 0)) throw Error('Invalid ' + k)
  }
  if (a.NUM_BEDS > 1000 || !Number.isFinite(a['Shape.area']) || a['Shape.area'] < 1)
    throw invalidSourceRecord;
  if (/^[1-6]02$/.test(a.CLASSCODE) && (a.LIVING_AREA_SQFT || a.NUM_BEDS || a.NUM_BATHS))
    throw Error('Vacant classification conflicts with building data')
  return { a, address, ring: rings[0] }
}

const layoutDefaults = {
  space_type: null,
  flooring_material_type: null,
  size_square_feet: null,
  has_windows: null,
  window_design_type: null,
  window_material_type: null,
  window_treatment_type: null,
  furnished: null,
  paint_condition: null,
  flooring_wear: null,
  clutter_level: null,
  visible_damage: null,
  countertop_material: null,
  cabinet_style: null,
  fixture_finish_quality: null,
  design_style: null,
  natural_light_quality: null,
  decor_elements: null,
  pool_type: null,
  pool_equipment: null,
  spa_type: null,
  safety_features: null,
  view_type: null,
  lighting_features: null,
  condition_issues: null,
  pool_condition: null,
  pool_surface_type: null,
  pool_water_quality: null,
}

const structureDefaults = {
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
}

const lotDefaults = {
  lot_type: null,
  lot_length_feet: null,
  lot_width_feet: null,
  lot_area_sqft: null,
  landscaping_features: null,
  view: null,
  fencing_type: null,
  fence_height: null,
  fence_length: null,
  driveway_material: null,
  driveway_condition: null,
  lot_condition_issues: null,
}

// Michigan Treasury real property class codes. The vacancy/improvement
// indicator is independent of a residential, commercial or industrial use.
function property(a) {
  const result = { parcel_identifier: a.PIN, property_type: 'LandParcel', property_legal_description_text: null }
  const code = a.CLASSCODE
  if (/^(?:10[123]|[234]0[1237])$/.test(code)) {
    result.property_usage_type = ['Agricultural', 'Commercial', 'Industrial', 'Residential'][+code[0] - 1]
    if (code === '403') result.property_usage_type = 'ResidentialCommonElementsAreas'
  }
  if (/^[1-6]01$/.test(code)) result.build_status = 'Improved'
  if (/^[1-6]02$/.test(code)) result.build_status = 'VacantLand'
  return result
}

// Planar area centroid of the captured WGS84 ring. Shift the origin
// to the first vertex to avoid cancellation on small lots.
function centroid(ring) {
  const [lon, lat] = ring[0]
  let area2 = 0, x = 0, y = 0
  for (let i = 1; i < ring.length; i++) {
    const x0 = ring[i - 1][0] - lon, y0 = ring[i - 1][1] - lat
    const x1 = ring[i][0] - lon, y1 = ring[i][1] - lat
    const cross = x0 * y1 - x1 * y0
    area2 += cross
    x += (x0 + x1) * cross
    y += (y0 + y1) * cross
  }
  if (!area2) throw Error('Degenerate parcel boundary')
  return { longitude: lon + x / (3 * area2), latitude: lat + y / (3 * area2) }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString
  const id = /^PIN='(\d{10})'$/.exec(q?.where?.[0])?.[1]
  const expected = query(id)
  if (captures.length !== 1 || captures[0].name !== 'parcel' || req?.url !== url || req.method !== 'GET' ||
      !valid(id) || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier, input.parcel_id].some(v => v != null && v !== id))
    throw invalidSourceRecord;
  const { a, address, ring } = parcel(JSON.parse(await readCapture('parcel')), id)
  const source = 'source_http_request_parcel'
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++sequence, type, from, to })
  async function save(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
  }
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.parcel)
  await save('property', property(a))
  await save('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await save('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await save('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
  await link('parcel_has_geometry', 'parcel', 'geometry')

  // Shape.area is in the layer's native Michigan South feet (EPSG:2253).
  const area = a['Shape.area']
  await save('location', { ...centroid(ring), township: null, range: null, section: null, block: null })
  await link('property_has_location', 'property', 'location')
  await save('lot', {
    ...lotDefaults, lot_area_sqft: Math.round(area), lot_size_acre: area / 43560,
    lot_type: area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
  })
  await link('property_has_lot', 'property', 'lot')
  const style = ['MidCenturyModern', 'Contemporary', 'Victorian', 'Ranch', 'Craftsman', 'Tudor', 'Minimalist', 'Colonial', 'Farmhouse']
    .find(v => v.toUpperCase() === clean(a.STRUCTURE_DESC).replace(/[ -]/g, ''))
  if (style) {
    await save('structure', { ...structureDefaults, architectural_style_type: style })
    await link('property_has_structure', 'property', 'structure')
  }
  async function room(type, index, details = {}) {
    const key = 'layout_' + type.replace(/ /g, '_').toLowerCase() + '_' + index
    await save('layout', {
      ...layoutDefaults, space_type: type, space_type_index: String(index),
      is_exterior: false, is_finished: true, ...details,
    }, key)
    await link('property_has_layout', 'property', key)
    if (style) await link('layout_has_structure', key, 'structure')
  }
  if (a.LIVING_AREA_SQFT > 0)
    await room('Living Area', 1, { livable_area_sq_ft: a.LIVING_AREA_SQFT, size_square_feet: a.LIVING_AREA_SQFT })
  for (let i = 1; i <= a.NUM_BEDS; i++) await room('Bedroom', i)
  // NUM_BATHS gives no fixture count or bath type. There is no generic bathroom enum.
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
