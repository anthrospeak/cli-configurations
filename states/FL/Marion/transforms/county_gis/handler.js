const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcel(v) {
  if (typeof v !== 'string' || !/^[A-Z0-9][A-Z0-9+-]{3,29}$/.test(v) || !/[1-9]/.test(v))
    throw Error('Invalid Marion parcel identifier')
  return v
}
function situs(line, second = '', city = '', zip = '') {
  let street = clean(line).toUpperCase().replace(/\./g, '')
  const unknown =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NONE|NULL|TBD|VACANT|REDACTED|CONFIDENTIAL|EXEMPT|NO ADDRESS|N\/A|UNK|UNAVAILABLE|NO SITUS|NO STREET|UNDETERMINED|UNDISCLOSED|UNDEFINED|INVALID|NOT AVAILABLE|NOT ASSIGNED|NOT APPLICABLE|NO LOCATION|NO SITE ADDRESS|UNADDRESSED|UNDEVELOPED|UNRATED|UNLOCATED|NOT PROVIDED|NOT KNOWN|NO ROAD|NO ADDRESS ASSIGNED|TO BE DETERMINED|NO NAME|NO PHYSICAL ADDRESS|WITHHELD)\b/
  city = clean(city).toUpperCase()
  zip = clean(zip)
  if (
    unknown.test(street) ||
    unknown.test(city) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^(?!00000|99999)\d{5}$/.test(zip))
  )
    throw invalidSourceRecord;
  let unit = null
  const u = /(?:^|\s)(?:(?:UNIT|APT|STE|SUITE|APARTMENT)\s+|#)\s*#?([A-Z0-9-]+)$/
  const extra = clean(second).toUpperCase()
  const onStreet = street.match(u)
  if (onStreet) {
    unit = onStreet[1]
    street = street.slice(0, onStreet.index)
  }
  if (extra) {
    const m = extra.match(u)
    if (unit || !m || m.index !== 0) throw invalidSourceRecord;
    unit = m[1]
  }
  if (unit && (unknown.test(unit) || !/[A-Z0-9]/.test(unit))) throw invalidSourceRecord;
  if (/#|\b(?:UNIT|APT|STE|SUITE|APARTMENT|BLDG|LOT|PO BOX)\b/.test(street) || !/^[A-Z0-9 '-]+$/.test(street))
    throw invalidSourceRecord;
  const words = street.split(' '),
    number = words.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing street number')
  const dir = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && dir.test(words.at(-1)) ? words.pop() : null
  const long = {
    LANE: 'LN',
    ROAD: 'RD',
    PLACE: 'PL',
    COURSE: 'CRSE',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    STREET: 'ST',
    COURT: 'CT',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
  }
  const last = words.at(-1)
  const suffix =
    words.length > 1 &&
    'Ave Blvd Cir Ct Crse Dr Hwy Ln Loop Pl Pkwy Rd St Ter Trl Way Run Pass Sq Trce Path Xing Plz Gln'
      .split(' ')
      .find((k) => k.toUpperCase() === (long[last] || last))
  if (suffix) words.pop()
  if (
    !words.length ||
    /^(?:0+|NA|NONE|N A|TEST|TBD|TBA|NOT ON FILE)$/.test(words.join(' ')) ||
    words.some((w) => dir.test(w)) ||
    !/[A-Z1-9]/.test(words.join(''))
  )
    throw Error('Invalid street name')
  return {
    street_number: number,
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    county_name: 'Marion',
    state_code: 'FL',
    country_code: 'US',
  }
}
const url = 'https://gis.marionfl.org/public/rest/services/General/ParcelsAndSubdivisions/MapServer/0/query'
const where = (id) => "PARCEL='" + id + "'"
function one(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1)
    throw invalidSourceRecord;
  const row = data.features[0].attributes
  const id = parcel(row.PARCEL)

  return { row, id, address: situs(row.SITUS_1, row.SITUS_2) }
}
function person(first, last, middle = null) {
  const title = (s) => s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (x) => x.toUpperCase())
  return {
    birth_date: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
    first_name: title(first),
    last_name: title(last),
    middle_name: middle ? title(middle) : null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  if (caps.length !== 1 || caps[0].name !== 'record' || caps[0].request.method !== 'GET')
    throw invalidSourceRecord;
  const request = caps[0].request
  const { id, row, address } = one(JSON.parse(await readCapture('record')))
  const q = request.multiValueQueryString
  if (request.url !== url || q?.where?.length !== 1 || q.where[0] !== where(id) || q.outFields?.[0] !== '*')
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.record)
  async function emit(type, row, name = type) {
    await writeJson(name, row)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await emit('normalized_address', address)
  // ZIP and ADD_* accompany owner correspondence. Only SITUS_* describes the property.
  const g = row
  const home = g.TYPE1 === '1F' && g.RESBLDS === 1 && g.BLDS === 1
  const built = home && g.YRBLT1 >= 1700 && g.YRBLT1 < 3000 ? g.YRBLT1 : undefined
  const zones = [...new Set([g.ZONE1, g.ZONE2, g.ZONE3].map(clean).filter(Boolean))]
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    property_structure_built_year: built,
    property_usage_type: home ? 'Residential' : undefined,
    build_status: g.BLDS > 0 ? 'Improved' : undefined,
    zoning: zones.join(', ') || undefined,
  })
  await emit('location', {
    township: clean(g.TWP) || null,
    range: clean(g.RGE) || null,
    section: clean(g.SEC) || null,
    block: null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Marion County parcel assessment',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (g.ACRES > 0) {
    await emit('lot', {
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
      lot_area_sqft: null,
      lot_size_acre: g.ACRES,
      lot_type: g.ACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const owner = clean(g.NAME)
  if (
    owner &&
    !/\b(?:TR|TRUST|HEIRS|ET|ESTATE|FAMILY|OF|AND|COUNTY|CITY|CHURCH|CONFIDENTIAL|EXEMPT|REDACTED|UNKNOWN|JR|SR|II|III)\b/.test(
      owner,
    )
  ) {
    if (/\b(?:LLC|INC|CORPORATION|LTD|CORP)\.?$/.test(owner)) {
      await emit('company', { name: owner, sunbiz_document_number: null })
      await link('company_has_property', 'company', 'property')
    } else if (
      /^[A-Z'-]{2,} [A-Z'-]{2,}(?: [A-Z'-]+)?$/.test(owner) &&
      !/\b(?:BANK|LLC|INC|CORP|PROPERTIES|INVESTMENTS|HOLDINGS|HOMES)\b/.test(owner)
    ) {
      const [last, first, middle] = owner.split(' ')
      await emit('person', person(first, last, middle))
      await link('person_has_property', 'person', 'property')
    }
  }
  if (g.BLDS > 0) {
    await emit('structure', {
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
      number_of_buildings: g.BLDS,
      number_of_stories: g.BLDS === 1 && g.STRY > 0 ? g.STRY : undefined,
    })
    await link('property_has_structure', 'property', 'structure')
  }
  if (g.WELL === 'Y' || g.SEPTIC === 'Y') {
    await emit('utility', {
      cooling_system_type: null,
      heating_system_type: null,
      public_utility_type: null,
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
      water_source_type: g.WELL === 'Y' ? 'Well' : null,
      sewer_type: g.SEPTIC === 'Y' ? 'Septic' : null,
    })
    await link('property_has_utility', 'property', 'utility')
  }
  // The residential use area establishes finished living space. BATHS is an equivalent, not a room breakdown.
  if (home && g.RESUSESF > 0) {
    const layout = (space_type, i) => ({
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
      space_type,
      space_type_index: String(i),
      is_finished: true,
      is_exterior: false,
    })
    await emit('layout', {
      ...layout('Building', 1),
      built_year: built,
      livable_area_sq_ft: g.RESUSESF,
      total_area_sq_ft: g.RESTOTSF >= g.RESUSESF ? g.RESTOTSF : undefined,
    })
    await link('property_has_layout', 'property', 'layout')
    for (let i = 1; i <= g.BEDS; i++) {
      const key = 'layout_bedroom_' + i
      await emit('layout', layout('Bedroom', i), key)
      await link('layout_has_layout', 'layout', key)
    }
  }
  // Only month and year are published. Keep the price without synthesizing a day.
  if (g.PR_1 > 0) {
    await emit('sales_history', { purchase_price_amount: g.PR_1, ownership_transfer_date: null })
    await link('property_has_sales_history', 'property', 'sales_history')
    if (clean(g.BK1) && clean(g.PG1)) {
      await emit('deed', { book: clean(g.BK1), page: clean(g.PG1) })
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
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
