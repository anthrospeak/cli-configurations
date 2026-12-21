function check(ok, message) {
  if (!ok) throw new Error(message)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const account = (v) => typeof v === 'string' && /^(?!0{9})\d{9}$/.test(v)
const unknown =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|VACANT|UNAVAILABLE|UNDEFINED|NONE|NULL|NO ADDRESS|NO SITUS|MISSING|PLACEHOLDER|NA|NOT ASSIGNED|NOT AVAILABLE|REDACTED|TBD|PENDING|WITHHELD|NO NAME)\b/
function site(raw, unit, zip) {
  const m = /^([1-9]\d*[A-Z]?(?:-\d+[A-Z]?)?) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
    clean(raw),
  )
  check(m && !unknown.test(m[2]), 'Missing or placeholder property street')
  const words = m[2].split(' ')
  const pre = words.length >= 3 && /^(N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  const tail = words.pop()
  const suffix =
    'St Ave Blvd Rd Dr Pkwy Ter Ln Way Pl Ct Cir Sq Aly Pike Hwy Walk Trl Row Plz Path Mews Mall Cres Pass Grn Run Park'
      .split(' ')
      .find((x) => x.toUpperCase() === tail)
  const name = words.join(' ')
  check(
    suffix &&
      /^[A-Z0-9 '-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|STE|SUITE|BLDG|AND|ADDRESS|BOX|N|S|E|W)\b|\b(?:ST|AVE|RD|DR|BLVD) \d/.test(name),
    'Ambiguous street',
  )
  const u = clean(unit) || m[3] || null
  check(
    !u ||
      (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(u) && !/^0+$/.test(u) && !unknown.test(u) && (!m[3] || m[3] === u)),
    'Conflicting unit',
  )
  const z = /^(191\d{2})(?:-?(\d{4}))?$/.exec(clean(zip))
  check(!clean(zip) || z, 'Invalid situs ZIP')
  return {
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_suffix_type: suffix,
    street_post_directional_text: null,
    unit_identifier: u,
    city_name: null,
    county_name: 'Philadelphia',
    state_code: 'PA',
    country_code: 'US',
    postal_code: z?.[1] || null,
    plus_four_postal_code: z?.[2] || null,
    route_number: null,
  }
}

const url = 'https://phl.carto.com/api/v2/sql'
function rows(data) {
  check(
    !data.error && Array.isArray(data.rows) && data.total_rows === data.rows.length,
    'Invalid CARTO response',
  )
  return data.rows
}

function opaSite(r) {
  const address = site(r.location, r.unit, r.zip_code)
  const expected = [
    clean(r.house_number) + clean(r.suffix),
    clean(r.street_direction),
    clean(r.street_name),
    clean(r.street_designation),
  ]
    .filter(Boolean)
    .join(' ')
  const base = [
    address.street_number,
    address.street_pre_directional_text,
    address.street_name,
    address.street_suffix_type,
  ]
    .filter(Boolean)
    .join(' ')
    .toUpperCase()
  // OPA state_code can describe an out-of-state mailing address. It is not a situs check.
  check(expected === base, 'Conflicting OPA address fields')
  return address
}

function parcel(data, id) {
  const list = rows(data)
  check(
    account(id) && list.length === 1 && list[0].parcel_number === id,
    'Missing or conflicting OPA account',
  )
  const r = list[0]
  return { r, address: opaSite(r) }
}

// Both endpoints are the City's OPA Properties and Assessment History release.
// Request only this account's own annual schedule, never a tax year inferred from a timestamp.
const scheduleQuery = (id) => ({
  q: ["SELECT * FROM assessments WHERE parcel_number='" + id + "' ORDER BY year DESC"],
})
function schedule(data, id) {
  const list = rows(data)
  check(
    list.length && new Set(list.map((x) => x.year)).size === list.length,
    'Missing or repeated assessment year',
  )
  for (const t of list) {
    check(
      t.parcel_number === id &&
        /^20\d\d$/.test(t.year) &&
        [t.taxable_land, t.taxable_building, t.exempt_land, t.exempt_building, t.market_value].every(
          (n) => Number.isFinite(n) && n >= 0,
        ),
      'Missing or conflicting annual values',
    )
    check(
      Math.abs(t.taxable_land + t.taxable_building + t.exempt_land + t.exempt_building - t.market_value) <
        0.01,
      'Inconsistent market value',
    )
  }
  return list
}

const query = (id) => ({
  q: [
    "SELECT p.*, ST_X(p.the_geom) AS lng, ST_Y(p.the_geom) AS lat, (SELECT count(*) FROM opa_properties_public AS d WHERE d.book_and_page=p.book_and_page) AS instrument_accounts FROM opa_properties_public AS p WHERE p.parcel_number='" +
      id +
      "'",
  ],
})
function day(s) {
  check(
    typeof s === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(s) &&
      s >= '1700-01-01' &&
      s < '2100-01-01' &&
      !['1899-12-30', '1900-01-01', '1970-01-01'].includes(s) &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    'Invalid calendar date',
  )
  return s
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function evidence(name, q) {
    const matches = caps.filter((c) => c.name === name)
    const req = matches[0]?.request
    const actual = req?.multiValueQueryString
    check(
      matches.length === 1 &&
        req.method === 'GET' &&
        req.url === url &&
        actual &&
        Object.keys(q).length === Object.keys(actual).length &&
        Object.keys(q).every((k) => JSON.stringify(actual[k]) === JSON.stringify(q[k])) &&
        input.capture_documents[name],
      'Capture does not match ' + name + ' query',
    )
    const ref = 'source_http_request_' + name
    await writeJson(ref, req)
    await link('source_http_request_has_source_document', ref, input.capture_documents[name])
  }
  async function add(type, value, key = type, source = 'record') {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  }

  function file(q, name) {
    return {
      name: name + '.json',
      original_url:
        url +
        '?' +
        Object.entries(q)
          .map(
            ([k, [v]]) =>
              k + '=' + encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
          )
          .join('&'),
    }
  }

  const data = JSON.parse(await readCapture('record'))
  const id = data.rows?.[0]?.parcel_number
  const { address, r } = parcel(data, id)
  check(caps.length === 2, 'Unexpected capture count')
  await evidence('record', query(id))
  async function attach(type, value, key = type, source = 'record') {
    await add(type, value, key, source)
    await link('property_has_' + (type === 'normalized_address' ? 'address' : type), 'property', key)
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }

  const title = 'OPA property'
  const personDefaults = {
    birth_date: null,
    first_name: null,
    last_name: null,
    middle_name: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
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

  const desc = clean(
    /^ROW\b/.test(clean(r.building_code_description_new))
      ? r.building_code_description_new
      : r.building_code_description,
  )
  const attachment = /^ROW\b/.test(desc)
    ? 'Attached'
    : /^(?:S\/D|SEMI[ \/]DET)\b/.test(desc)
      ? 'SemiDetached'
      : /^DET\b/.test(desc)
        ? 'Detached'
        : null
  if (/^ROW\b/.test(desc)) property.structure_form = 'TownhouseRowhouse'
  if (address.unit_identifier && /\bCONDO\b/.test(desc)) {
    property.property_type = 'Condominium'
    property.ownership_estate_type = 'Condominium'
  }
  const category = clean(r.category_code_description)
  if (category === 'SINGLE FAMILY') {
    property.property_type = 'SingleFamily'
    property.number_of_units = 1
    property.number_of_units_type = 'One'
    property.property_usage_type = 'Residential'
    if (/^(?:S\/D|SEMI\/DET)\b/.test(desc)) property.structure_form = 'SingleFamilySemiDetached'
    if (/^DET\b/.test(desc)) property.structure_form = 'SingleFamilyDetached'
  } else if (category === 'COMMERCIAL') property.property_usage_type = 'Commercial'
  else if (category === 'INDUSTRIAL') property.property_usage_type = 'Industrial'
  else if (category === 'VACANT LAND') {
    property.property_type = 'VacantLand'
    property.build_status = 'VacantLand'
  } else if (category === 'MULTI FAMILY') {
    property.property_type = 'MultipleFamily'
    property.property_usage_type = 'Residential'
  }
  if (clean(r.zoning) && !unknown.test(clean(r.zoning))) property.zoning = clean(r.zoning)
  if (/^(?:1[6-9]|20)\d\d$/.test(r.year_built) && Number(r.year_built) <= new Date().getUTCFullYear() + 1) {
    check(property.build_status !== 'VacantLand', 'Building on vacant account')
    property.property_structure_built_year = Number(r.year_built)
    property.build_status = 'Improved'
  }

  const owners = [r.owner_1, r.owner_2],
    area = r.total_area,
    stories = r.number_stories
  await add('property', property)
  await attach('normalized_address', address)
  await attach('file', file(query(id), title + ' ' + id))

  const location = { township: null, range: null, section: null, block: null }
  if (r.lat != null || r.lng != null) {
    check(
      Number.isFinite(r.lat) &&
        Number.isFinite(r.lng) &&
        r.lat > 39.8 &&
        r.lat < 40.2 &&
        r.lng > -75.4 &&
        r.lng < -74.9,
      'Invalid Philadelphia point',
    )
    location.latitude = r.lat
    location.longitude = r.lng
  }
  await attach('location', location)

  await attach('parcel', { parcel_identifier: id })
  const positive = (n) => Number.isSafeInteger(n) && n > 0
  if (positive(area)) {
    const lot = { ...lotDefaults, lot_area_sqft: area, lot_size_acre: area / 43560 }
    if (positive(r.frontage)) lot.lot_length_feet = r.frontage
    if (positive(r.depth)) lot.lot_width_feet = r.depth
    await attach('lot', lot)
  }
  if (stories > 0 || attachment) {
    const structure = { ...structureDefaults, attachment_type: attachment }
    if (stories > 0) structure.number_of_stories = stories
    await attach('structure', structure)
  }
  for (const [index, owner] of owners.entries()) {
    const name = clean(owner)
    if (!name || unknown.test(name) || owners.slice(0, index).some((o) => clean(o) === name)) continue
    if (/\b(?:LLC|INC|CORP|CORPORATION|COMPANY|LP|LLP|LTD|SVCS)\.?$/.test(name)) {
      const key = 'company_' + (index + 1)
      await add('company', { name, sunbiz_document_number: null }, key)
      await link('company_has_property', key, 'property')
    } else if (
      /^[A-Z'-]+ [A-Z'-]+(?: [A-Z])?$/.test(name) &&
      !/\b(?:TR|TRUST|CO|CITY|BANK|CHURCH|ASSOCIATES|PARTNERS|ESTATE|HOLDINGS|PROPERTIES|GROUP|INVESTMENTS|LLC|INC|ASSN|ET|AL|JR|SR|AUTHORITY|HOUSING|UNIVERSITY|SCHOOL|REALTY|MANAGEMENT|FOUNDATION|DEVELOPMENT|PHILADELPHIA)\b/.test(
        name,
      )
    ) {
      const [last_name, first_name, middle_name = null] = name
        .toLowerCase()
        .replace(/\b[a-z]/g, (c) => c.toUpperCase())
        .split(' ')
      const key = 'person_' + (index + 1)
      await add('person', { ...personDefaults, first_name, last_name, middle_name }, key)
      await link('person_has_property', key, 'property')
    }
  }

  const utilityDefaults = {
    cooling_system_type: null,
    heating_system_type: null,
    public_utility_type: null,
    sewer_type: null,
    water_source_type: null,
    plumbing_system_type: null,
    plumbing_system_type_other_description: null,
    electrical_panel_capacity: null,
    electrical_wiring_type: null,
    hvac_condensing_unit_present: null,
    electrical_wiring_type_other_description: null,
    solar_panel_type: null,
    solar_panel_type_other_description: null,
    smart_home_features: null,
    smart_home_features_other_description: null,
    hvac_unit_condition: null,
    hvac_unit_issues: null,
  }
  const layoutDefaults = {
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
  }
  if (r.lat != null) {
    await add('geometry', { latitude: r.lat, longitude: r.lng })
    await link('normalized_address_has_geometry', 'normalized_address', 'geometry')
  }
  if (r.central_air === 'Y')
    await attach('utility', { ...utilityDefaults, cooling_system_type: 'CentralAir' })
  // Restrict finished space to the reported livable portion of a dwelling.
  if (property.property_usage_type === 'Residential' && positive(r.total_livable_area)) {
    const base = { ...layoutDefaults, is_finished: true, is_exterior: false }
    const living = {
      ...base,
      space_type: 'Building',
      space_type_index: '1',
      livable_area_sq_ft: r.total_livable_area,
    }
    if (property.property_structure_built_year) living.built_year = property.property_structure_built_year
    await attach('layout', living)
    if (stories > 0 || attachment) await link('layout_has_structure', 'layout', 'structure')
    if (r.central_air === 'Y') await link('layout_has_utility', 'layout', 'utility')
    if (positive(r.number_of_bedrooms) && r.number_of_bedrooms <= 100) {
      for (let i = 1; i <= r.number_of_bedrooms; i++) {
        const key = 'layout_' + i
        await add('layout', { ...base, space_type: 'Bedroom', space_type_index: String(i) }, key)
        await link('layout_has_layout', 'layout', key)
      }
    }
  }
  if (r.sale_date) {
    const sale = { ownership_transfer_date: day(r.sale_date.slice(0, 10)) }
    const instrument = /^(?!0+$)\d{8}$/.test(r.book_and_page)
    const reference = /^(?!0+$)\d{7,8}$/.test(r.book_and_page)
    if (reference && r.instrument_accounts === 1 && Number.isFinite(r.sale_price) && r.sale_price > 0)
      sale.purchase_price_amount = r.sale_price
    await attach('sales_history', sale)
    if (instrument) {
      await add('deed', { instrument_number: r.book_and_page })
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
  }

  const years = schedule(JSON.parse(await readCapture('history')), id)
  await evidence('history', scheduleQuery(id))
  await attach('file', file(scheduleQuery(id), 'OPA assessments ' + id), 'file_history', 'history')
  for (const t of years) {
    const key = 'tax_' + t.year
    const taxable = t.taxable_land + t.taxable_building
    await attach(
      'tax',
      {
        tax_year: Number(t.year),
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
        property_assessed_value_amount: t.market_value,
        property_market_value_amount: t.market_value,
        property_building_amount: t.taxable_building + t.exempt_building,
        property_land_amount: t.taxable_land + t.exempt_land,
        property_taxable_value_amount: taxable,
        city_taxable_value_amount: taxable,
        property_exemption_amount: t.exempt_land + t.exempt_building,
      },
      key,
      'history',
    )

    if (
      t === years[0] &&
      r.homestead_exemption > 0 &&
      r.homestead_exemption <= t.exempt_land + t.exempt_building &&
      ['market_value', 'taxable_land', 'taxable_building', 'exempt_land', 'exempt_building'].every(
        (k) => r[k] === t[k],
      )
    ) {
      await add('tax_exemption', {
        tax_year: Number(t.year),
        exemption_type: 'Homestead',
        exemption_value: r.homestead_exemption,
      })
      await link('tax_exemption_has_source_http_request', 'tax_exemption', 'source_http_request_history')

      await add('tax_jurisdiction', {
        jurisdiction_name: 'City of Philadelphia',
        jurisdiction_type: 'Municipal',
      })
      await link('tax_has_tax_jurisdiction', key, 'tax_jurisdiction')
      await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', 'tax_exemption')
    }
  }
}




async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
