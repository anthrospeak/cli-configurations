const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:UNASSIGNED|UNNAMED|UNKNOWN|UNK|NOT AVAILABLE|NOT ASSIGNED|NULL|NONE|N A|NA|VARIOUS|MULTIPLE|VACANT|TBA|TBD|TEST|UNAVAILABLE|INVALID|REDACTED|WITHHELD|PLACEHOLDER|NO (?:SITUS|ADDRESS|STREET)|BOX|X{2,})\b/
const suffix = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  STREET: 'St',
  DRIVE: 'Dr',
  ROAD: 'Rd',
  HIGHWAY: 'Hwy',
  COURT: 'Ct',
  WAY: 'Way',
  PLACE: 'Pl',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  PARKWAY: 'Pkwy',
  ALLEY: 'Aly',
  COVE: 'Cv',
  LOOP: 'Loop',
  SQUARE: 'Sq',
  ROW: 'Row',
  PASS: 'Pass',
  RUN: 'Run',
  PLAZA: 'Plz',
  PARK: 'Park',
  PATH: 'Path',
  WALK: 'Walk',
  GROVE: 'Grv',
  RIDGE: 'Rdg',
  BEND: 'Bnd',
  POINT: 'Pt',
  COMMON: 'Cmn',
}
const direction = { EAST: 'E', WEST: 'W', NORTH: 'N', SOUTH: 'S' }
function unit(text) {
  if (!text) return null
  const m = /^(?:UNIT|APT|STE|SUITE|SPACE|#) *(?:SUITE )?([A-Z\d]+(?:-[A-Z\d]+)*)$/.exec(text)
  if (!m || invalid.test(m[1]) || /^0+$|^(?:UNIT|APT|STE|SUITE|SPACE|BLDG)$/.test(m[1]))
    throw invalidSourceRecord;
  return m[1]
}
function site(line, city, zip, secondary = '') {
  const m = /^([1-9]\d{0,5}) ([A-Z\d][A-Z\d '.-]*?) ([A-Z]+)(?: ((?:UNIT|APT|STE|SUITE|SPACE|#).*))?$/.exec(
    line,
  )
  if (
    !m ||
    /^9{5,}$/.test(m[1]) ||
    invalid.test(line) ||
    invalid.test(city) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !suffix[m[3]] ||
    !/[A-Z]/.test(m[2]) ||
    /\b(?:UNIT|APT|STE|SUITE|SPACE|BLDG|LOT|PMB)\b/.test(m[2])
  )
    throw invalidSourceRecord;
  const inline = unit(m[4]),
    extra = unit(secondary)
  if (inline && extra && inline !== extra) throw Error('Conflicting site units')
  const parts = m[2].split(' ')
  const pre = parts.length > 1 && direction[parts[0]] ? direction[parts.shift()] : null
  const street = parts.join(' ')
  if (/\b(?:E|N|NE|NW|S|SE|SW|W)\b/.test(street)) throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: street,
    street_suffix_type: suffix[m[3]],
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    unit_identifier: inline || extra,
    route_number: null,
    city_name: city,
    county_name: 'Solano',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: null,
  }
}
const url =
  'https://services2.arcgis.com/SCn6czzcqKAFwdGU/arcgis/rest/services/Parcels_Public_Aumentum/FeatureServer/0/query'
const valid = (id) => typeof id === 'string' && /^(?!0{10}$)\d{10}$/.test(id)
const query = (id) => ({
  where: ["parcelid='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function check(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw invalidSourceRecord;
  const { attributes: p, geometry } = data.features[0]
  // lowparceli can identify the lot, not this individual condominium APN.
  if (p.parcelid !== id || p.asmtnum !== id || p.status !== 'AC' || p.p_inactive != null)
    throw invalidSourceRecord;
  for (const link of [p.propurl, p.taxinfo]) {
    if (link && !link.includes('?p=' + id + '&')) throw invalidSourceRecord;
  }
  const line = clean(p.p_address),
    road = clean(p.siteroad)
  if (
    p.situs !== 'YS' ||
    !Number.isSafeInteger(p.sitenum) ||
    !road ||
    !line.startsWith(p.sitenum + ' ' + road + ' ') ||
    !Object.hasOwn(p, 'unitbldg')
  )
    throw invalidSourceRecord;
  const address = site(line, clean(p.sitecity), null, clean(p.unitbldg))
  if (
    [address.street_pre_directional_text, address.street_name].filter(Boolean).join(' ') !==
    road.replace(/^(EAST|WEST|NORTH|SOUTH) /, (_, d) => direction[d] + ' ')
  )
    throw invalidSourceRecord;
  return { p, address, geometry }
}
function point(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -123 || x > -121 || y < 37.8 || y > 39)
    throw Error('Unexpected Solano coordinates')
  return { longitude: x, latitude: y }
}
function assessment(p) {
  const components = [p.valland, p.valimp, p.valtv, p.valfme, p.valpp, p.valpen]
  if (
    !Number.isInteger(p.rollyear) ||
    p.rollyear < 1900 ||
    p.rollyear > 2100 ||
    components.some((v) => v != null && (!Number.isSafeInteger(v) || v < 0)) ||
    (p.valland == null && p.valimp == null)
  )
    throw Error('Incomplete or invalid assessment')
  const tax = {
    tax_year: p.rollyear,
    property_land_amount: p.valland ?? null,
    property_building_amount: p.valimp ?? null,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
  // Gross assessed real estate, only when no other roll components enter the total.
  if (components.every(Number.isSafeInteger) && components.slice(2).every((v) => v === 0))
    tax.property_assessed_value_amount = p.valland + p.valimp
  return tax
}
function property(p) {
  const use = clean(p.use_desc)
  const prop = {
    property_type: 'LandParcel',
    parcel_identifier: p.parcelid,
    property_legal_description_text: null,
  }
  if (/\b(?:SINGLE FAMILY|RESIDENTIAL|APARTMENT|DUPLEX|TRIPLEX|FOURPLEX)\b/.test(use))
    prop.property_usage_type = 'Residential'
  else if (/\bOFFICE\b/.test(use)) prop.property_usage_type = 'OfficeBuilding'
  else if (/\bCOMMERCIAL\b/.test(use)) prop.property_usage_type = 'Commercial'
  else if (/\bINDUSTRIAL\b/.test(use)) prop.property_usage_type = 'Industrial'
  else if (/\bAGRICULTURAL\b/.test(use)) prop.property_usage_type = 'Agricultural'
  if (/^SINGLE FAMILY (?:RESIDENCE|CONDOMINIUM\/PUD)$/.test(use)) {
    prop.number_of_units_type = 'One'
    prop.number_of_units = 1
  }
  if (clean(p.subdiv)) prop.subdivision = clean(p.subdiv)
  const zones = [p.zone1, p.zone2, p.zone3].filter((z) => clean(z))
  if (zones.length) prop.zoning = zones.map((z) => z.trim()).join(' / ')
  if (p.yrbuilt >= 1800 && p.yrbuilt <= p.rollyear && Number.isInteger(p.yrbuilt))
    prop.property_structure_built_year = p.yrbuilt
  if (p.total_area >= 10) prop.total_area = String(p.total_area)
  if (p.valimp > 0 || p.total_area > 0) prop.build_status = 'Improved'
  else if (/\bVACANT\b/.test(use) && p.valimp === 0) prop.build_status = 'VacantLand'
  return prop
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const records = input.captures.captures,
    request = records[0]?.request
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.features?.[0]?.attributes?.parcelid
  const expected = query(id),
    q = request?.multiValueQueryString
  if (
    records.length !== 1 ||
    records[0].name !== 'parcel' ||
    request?.method !== 'GET' ||
    request.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
    (input.parcel_id != null && input.parcel_id !== id)
  )
    throw invalidSourceRecord;
  const { p, address, geometry } = check(data, id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function emit(name, value, type = name) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  async function add(type, value, name = type) {
    await emit(name, value, type)
    await link('property_has_' + type, 'property', name)
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  const prop = property(p)
  await emit('property', prop)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  const center = point(p.xcentroid, p.ycentroid)
  await add('location', { ...center, block: null, section: null, range: null, township: null })
  await add('tax', assessment(p))
  const districts = [
    ['school', 'School District'],
    ['fire', 'Fire District'],
    ['water', 'Water District'],
    ['airboard', 'Special District'],
    ['soilcons', 'Special District'],
  ]
  if (/ CITY$/.test(clean(p.tac_city))) {
    await emit(
      'district_city',
      { jurisdiction_name: clean(p.tac_city), jurisdiction_type: 'Municipal' },
      'tax_jurisdiction',
    )
    await link('tax_has_tax_jurisdiction', 'tax', 'district_city')
  }
  for (const [key, category] of districts) {
    const title = clean(p['d_' + key] || p['desc_' + key])
    if (!title) continue
    const name = 'district_' + key
    await emit(name, { jurisdiction_name: title, jurisdiction_type: category }, 'tax_jurisdiction')
    await link('tax_has_tax_jurisdiction', 'tax', name)
  }
  for (const [name, label, original_url] of [
    ['map', 'Tax map', p.taxmaplink],
    ['assessor', 'Assessor detail', p.propurl],
    ['account', 'Tax account', p.taxinfo],
  ]) {
    if (!original_url) continue
    if (
      !/^https:\/\/(?:ca-solano\.publicaccessnow\.com|sadoitinqmaps\.blob\.core\.windows\.net)\//.test(
        original_url,
      )
    )
      throw Error('Unexpected linked record host')
    await add('file', { original_url, name: label + ' for Solano APN ' + id }, name)
  }
  await add('parcel', { parcel_identifier: id })
  const shape = { ...center }
  if (!geometry?.rings?.length) throw invalidSourceRecord;
  // A single polygon list cannot represent holes or disconnected pieces.
  if (geometry.rings.length === 1) {
    const ring = geometry.rings[0]
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw invalidSourceRecord;
    shape.polygon = ring.map(([x, y]) => point(x, y))
  }
  await emit('geometry', shape)
  await link('parcel_has_geometry', 'parcel', 'geometry')
  const area = p.lotsize > 0 ? p.lotsize : null,
    acres = p.acres > 0 ? p.acres : null
  if (acres || area) {
    if (area && acres && Math.abs(area - acres * 43560) > 220) throw invalidSourceRecord;
    await add('lot', {
      lot_area_sqft: area,
      lot_size_acre: acres,
      lot_type:
        (area ?? acres * 43560) > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
  }
  const empty = (keys) => Object.fromEntries(keys.split(' ').map((k) => [k, null]))
  if (p.stories > 0)
    await add('structure', {
      ...empty(
        'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
      ),
      number_of_stories: p.stories,
    })
  if (['YS', 'NO'].includes(p.solar))
    await add('utility', {
      ...empty(
        'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
      ),
      solar_panel_present: p.solar === 'YS',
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
