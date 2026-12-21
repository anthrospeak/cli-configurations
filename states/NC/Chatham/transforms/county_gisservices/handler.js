const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{7}$/
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw invalidSourceRecord;
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) && !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Chatham',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const endpoint =
  'https://gisservices.chathamcountync.gov/opendataagol/rest/services/Cadastral/Chatham_PropertyImprovements/MapServer/0/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || !data.features.length)
    throw invalidSourceRecord;
  const rows = data.features.map((f) => f.attributes)
  const p = rows[0]
  const site = street(p.physical_street_address, p.community_name)
  const seen = new Set()
  for (const r of rows) {
    if (
      !parcelPattern.test(id) ||
      r.parcel_number !== id ||
      r.parcel_number_short !== String(Number(id)) ||
      !Number.isInteger(r.OBJECTID) ||
      seen.has(r.OBJECTID)
    )
      throw invalidSourceRecord;
    seen.add(r.OBJECTID)
    for (const field of [
      'physical_street_address',
      'community_name',
      'parcel_year',
      'alternate_parcel_number',
      'legal_desc1',
      'zoning',
      'township_name',
      'jan1_total_ASV',
      'gross_current_acres',
    ]) {
      if (clean(r[field]) !== clean(p[field])) throw Error('Conflicting ' + field)
    }
    if (clean(r.site_address) && clean(r.site_address) !== clean(p.physical_street_address))
      throw Error('Improvement site or unit mismatch')
  }
  if (new Set(rows.map((r) => r.building_id)).size !== rows.length) throw invalidSourceRecord;
  assessment(p)
  return { rows, p, site }
}

function assessment(p) {
  if (!Number.isInteger(p.parcel_year) || p.parcel_year < 1901 || p.parcel_year > 2099)
    throw Error('Missing tax year')
  for (const key of ['FMV', 'ASV']) {
    const [land, building, total] = ['land', 'bldg', 'total'].map((x) => p['jan1_' + x + '_' + key])
    if (
      ![land, building, total].every((v) => Number.isFinite(v) && v >= 0) ||
      Math.abs(land + building - total) > 1
    )
      throw Error('Conflicting January assessment')
  }
  return {
    tax_year: p.parcel_year,
    property_assessed_value_amount: p.jan1_total_ASV,
    property_land_amount: p.jan1_land_ASV,
    property_building_amount: p.jan1_bldg_ASV,
    property_market_value_amount: p.jan1_total_FMV,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}
function district(p) {
  const name = clean(p.tax_district_desc)
  const category = /FIRE DIST/.test(name) ? 'Fire District' : / CITY$/.test(name) ? 'Municipal' : null
  return { name, category }
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}
function ownerParty(raw) {
  const name = clean(raw).replace(/,$/, '')
  if (!name || /;|\b(?:TRUST|TRUSTEE|HEIRS|ETAL|ESTATE|ET ALS?|UNKNOWN|UNASSIGNED|ETUX|AND)\b/.test(name))
    return
  if (
    /\b(?:LLC|INC|CORP|COMPANY|LTD|LLP|LP|ASSOCIATION)$/.test(name) &&
    !/, /.test(name.replace(/, (LLC|INC)$/, ' $1'))
  )
    return ['company', { name, sunbiz_document_number: null }]
  const p = /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
  if (!p || /\b(?:JR|SR|III?|IV|LLC|STATE|COUNTY|CITY|TRUSTEES|HOLDINGS|DEVELOPMENT|PROPERTIES)\b/.test(name))
    return
  const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase()) || null
  return [
    'person',
    {
      last_name: title(p[1]),
      first_name: title(p[2]),
      middle_name: title(p[3]),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function parties(put, link) {
  const cache = new Map()
  return async function add(names, sale) {
    for (const raw of new Set(names.map(clean))) {
      const party = ownerParty(raw)
      if (!party) continue
      const [type, entity] = party
      const key = JSON.stringify(entity)
      if (!cache.has(key)) cache.set(key, await put(type, entity, 'parcel', type + '_' + (cache.size + 1)))
      if (sale) await link('sales_history_has_' + type, sale, cache.get(key))
      else await link(type + '_has_property', cache.get(key), 'property')
    }
  }
}

function structure(fields) {
  return {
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
    ...fields,
  }
}

function layout(fields) {
  return {
    space_type: null,
    space_type_index: null,
    flooring_material_type: null,
    size_square_feet: null,
    has_windows: null,
    window_design_type: null,
    window_material_type: null,
    window_treatment_type: null,
    is_finished: null,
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
    is_exterior: null,
    pool_condition: null,
    pool_surface_type: null,
    pool_water_quality: null,
    ...fields,
  }
}

function lot(acres, area) {
  return {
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
    lot_size_acre: acres > 0 ? acres : null,
    lot_area_sqft: area > 0 ? Math.round(area) : null,
    lot_type:
      acres > 0 ? (acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre') : null,
  }
}

async function boundary(data, put, link) {
  const rings = data.features[0].geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || !rings?.length) throw invalidSourceRecord;
  // A single polygon array cannot represent multiple components or holes.
  if (rings.length !== 1) return
  const points = rings[0]
  if (
    points.length < 4 ||
    points.some(
      ([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || x < -85 || x > -75 || y < 33 || y > 37,
    ) ||
    points[0][0] !== points.at(-1)[0] ||
    points[0][1] !== points.at(-1)[1]
  )
    throw Error('Invalid parcel ring')
  await put('geometry', { polygon: points.map(([longitude, latitude]) => ({ longitude, latitude })) })
  await link('parcel_has_geometry', 'parcel', 'geometry')
}
async function mapPreparedRecord(helpers) {
  const { caps, put, link, verify, finish } = context(helpers)
  const request = caps[0]?.request,
    q = request?.multiValueQueryString
  const id = /^parcel_number='(\d{7})'$/.exec(q?.where?.[0])?.[1]
  if (
    !id ||
    q.where.length !== 1 ||
    request.url !== endpoint ||
    request.method !== 'GET' ||
    q.outFields?.[0] !== '*' ||
    caps[0].name !== 'parcel'
  )
    throw invalidSourceRecord;
  verify(id)
  const data = JSON.parse(await helpers.readCapture('parcel'))
  const { p, rows, site } = parcel(data, id)
  const property = {
    parcel_identifier: id,
    property_type: p.jan1_bldg_ASV > 0 ? 'Building' : 'LandParcel',
    property_legal_description_text: clean(p.legal_desc1) || null,
  }
  if (p.jan1_bldg_ASV > 0) property.build_status = 'Improved'
  if (clean(p.zoning)) property.zoning = clean(p.zoning)
  const mains = rows.filter((r) => clean(r.primary_structure) !== 'OUTBUILDINGS')
  if (mains.length) {
    const kind = clean(mains[0].property_use)
    const use = { RES: 'Residential', COM: 'Commercial', IND: 'Industrial' }[kind]
    if (use && mains.every((b) => clean(b.property_use) === kind)) property.property_usage_type = use
    if (mains.every((b) => b.completion_percentage > 0 && b.completion_percentage < 100))
      property.build_status = 'UnderConstruction'
    if (
      mains.every((b) => b.year_built === mains[0].year_built) &&
      Number.isInteger(mains[0].year_built) &&
      mains[0].year_built > 1600 &&
      mains[0].year_built <= p.parcel_year
    )
      property.property_structure_built_year = mains[0].year_built
    if (mains.length === 1) {
      const b = mains[0]
      if (clean(b.primary_structure) === 'SINGLE FAMILY') property.number_of_units = 1
      if (clean(b.primary_structure) === 'MODULAR') property.structure_form = 'Modular'
      if (use === 'Residential' && b.gross_living_area > 0)
        property.livable_floor_area = String(b.gross_living_area)
    }
  }

  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const legal = clean(p.legal_desc1)
  const location = {
    lot: /^LOT ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    block: /\bBL(?:OCK|K) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    section: null,
    range: null,
    township: clean(p.township_name) || null,
  }
  await put('location', location)
  await link('property_has_location', 'property', 'location')
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await boundary(data, put, link)
  if (p.gross_current_acres > 0 || p.Shape_Area > 0) {
    await put('lot', lot(p.gross_current_acres, p.Shape_Area))
    await link('property_has_lot', 'property', 'lot')
  }
  await parties(put, link)(clean(p.current_owners).split(';'))
  await put('tax', assessment(p))
  await link('property_has_tax', 'property', 'tax')
  const { name, category } = district(p)
  if (name) {
    await put('tax_jurisdiction', { jurisdiction_name: name, jurisdiction_type: category })
    await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
  }
  const details = {}
  if (mains.length && mains.length === rows.length) details.number_of_buildings = mains.length
  if (mains.length === 1) {
    const b = mains[0]
    if (b.Stories > 0) details.number_of_stories = b.Stories
    if (/WOOD FRAME/.test(clean(b.notes))) details.primary_framing_material = 'Wood Frame'
  }
  if (Object.keys(details).length) {
    await put('structure', structure(details))
    await link('property_has_structure', 'property', 'structure')
  }
  for (const b of mains) {
    const finish = / - (FINISHED|UNFINISHED)$/.exec(clean(b.Attached_garage))
    if (!finish || !Number.isInteger(b.building_id) || b.building_id < 1) continue
    const key = await put(
      'layout',
      layout({
        space_type: 'Attached Garage',
        space_type_index: String(b.building_id),
        building_number: b.building_id,
        is_finished: finish[1] === 'FINISHED',
        is_exterior: false,
      }),
      'parcel',
      'layout_' + b.building_id,
    )
    await link('property_has_layout', 'property', key)
  }

  finish()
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
