// City of Cambridge Assessing Department, annual property database extracts.
const url = 'https://data.cambridgema.gov/resource/eey2-rv59.json'
const clean = (s) =>
  s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' ')
function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d+[A-Z]?-\d+[A-Z]?(?:-[A-Z0-9]+)*$/.test(id) ||
    !/[1-9]/.test(id)
  )
    throw invalidSourceRecord;
  return { map_lot: [id], $order: ['yearofassessment DESC'], $limit: ['101'] }
}
function unit(r) {
  const value = clean(r.unit)
  return value === 'NONE' ? '' : value
}
function records(rows, id) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 100)
    throw invalidSourceRecord;
  const latest = rows[0]
  let prior = Infinity
  for (const a of rows) {
    const year = Number(a.yearofassessment)
    if (
      a.map_lot !== id ||
      (clean(a.gisid) &&
        clean(a.gisid) !== 'NONE' &&
        clean(a.gisid) !== id &&
        !unit(a)) ||
      !/^[1-9]\d*$/.test(a.pid) ||
      a.pid !== latest.pid ||
      a.bldgnum !== '1' ||
      !Number.isSafeInteger(year) ||
      year < 2016 ||
      year >= prior ||
      year > 2100 ||
      !clean(a.address) ||
      clean(a.address) !== clean(latest.address) ||
      unit(a) !== unit(latest) ||
      (/^102/.test(a.stateclasscode) && !unit(a))
    )
      throw invalidSourceRecord;
    prior = year
  }
  return latest
}
// Each fiscal row repeats its last known sale. Reconcile references before deduplication.
function sales(rows) {
  const events = new Map()
  for (const a of rows) {
    if (
      !a.saledate ||
      /^(?:1899-12-3[01]|1900-01-01|1970-01-01)T/.test(a.saledate)
    )
      continue
    const d = a.saledate.slice(0, 10)
    if (
      !/^(18|19|20)\d\d-\d\d-\d\dT00:00:00(\.000)?$/.test(a.saledate) ||
      new Date(d).toISOString().slice(0, 10) !== d ||
      Number(d.slice(0, 4)) > Number(a.yearofassessment)
    )
      throw invalidSourceRecord;
    const m = /^(\d+)\s*\/\s*(\d+)$/.exec(clean(a.book_page))
    const ref =
      m && Number(m[1]) && Number(m[2]) ? { book: m[1], page: m[2] } : null
    const event = events.get(d) || { date: d, price: null, ref: null }
    if (
      ref &&
      event.ref &&
      (Number(ref.book) !== Number(event.ref.book) ||
        Number(ref.page) !== Number(event.ref.page))
    )
      throw Error('Conflicting transfer references')
    if (ref && !event.ref) event.ref = ref
    const price = Number(a.saleprice)
    if (price > 0 && Number.isSafeInteger(price)) {
      if (event.price !== null && event.price !== price)
        throw invalidSourceRecord;
      event.price = price
    }
    events.set(d, event)
  }
  return [...events.values()].sort((a, b) => (a.date < b.date ? 1 : -1))
}
function allocation(event) {
  if (!(event.price > 1)) return null
  const same =
    "saledate='" + event.date + "T00:00:00' AND saleprice=" + event.price
  const ref = event.ref
  const refs = ref
    ? [0, 1, 2, 3, 4].map(
        (n) => "'" + ref.book + '/' + ' '.repeat(n) + ref.page + "'",
      )
    : []
  const where = ref
    ? '(' + same + ') OR book_page IN (' + refs.join(',') + ')'
    : same
  return { $select: ['count(distinct map_lot) as parcels'], $where: [where] }
}
function unique(data) {
  if (
    !Array.isArray(data) ||
    data.length !== 1 ||
    !/^[1-9]\d*$/.test(data[0].parcels)
  )
    throw Error('Missing allocation count')
  return data[0].parcels === '1'
}
const bad =
  /\b(?:UNKNOWN|UNNAMED|NO NAME|UNKN|NA|NOT APPLICABLE|UNDEVELOPED|NOT PROVIDED|TBA|PENDING|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|VARIOUS|MULTIPLE|NONE|NULL|NO ADDRESS|NO STREET|NOT AVAILABLE|NOT ASSIGNED|VACANT|TBD|UNK|PO BOX|N\/A)\b/
function streetParts(raw) {
  const tokens = raw.replace(/\./g, '').split(' ')
  const dir = /^(?:[NS][EW]?|[EW])$/
  const post =
    tokens.length > 2 && dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = {
    STREET: 'St',
    ST: 'St',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    ROAD: 'Rd',
    RD: 'Rd',
    DRIVE: 'Dr',
    DR: 'Dr',
    COURT: 'Ct',
    CT: 'Ct',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    LANE: 'Ln',
    LN: 'Ln',
    PLACE: 'Pl',
    PL: 'Pl',
    WAY: 'Way',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    TERRACE: 'Ter',
    TER: 'Ter',
    PARKWAY: 'Pkwy',
    PKWY: 'Pkwy',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    TRAIL: 'Trl',
    TRL: 'Trl',
    SQUARE: 'Sq',
    SQ: 'Sq',
    PATH: 'Path',
    PARK: 'Park',
    PK: 'Park',
    LOOP: 'Loop',
    PIKE: 'Pike',
    TURNPIKE: 'Tpke',
    TPKE: 'Tpke',
    EXT: 'Ext',
  }
  const suffix = tokens.length > 1 ? suffixes[tokens.at(-1)] : null
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some((t) => dir.test(t)) ||
    /\b(?:APT|UNIT|SUITE|STE|REAR|LOT|BLDG|FLOOR|UNITS|UNKN|NA)\b| \d+$/.test(
      name,
    ) ||
    (!suffix && tokens.length > 1)
  )
    throw invalidSourceRecord;
  return {
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
  }
}
function address(a) {
  const line = clean(a.address),
    u = unit(a)
  const m = /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9 .'-]+)$/.exec(line)
  if (
    !m ||
    bad.test(line) ||
    (u &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(u) ||
        bad.test(u) ||
        /^(?:0+|REAR|SIDE|UNIT|APT|STE|SUITE)$/.test(u)))
  )
    throw invalidSourceRecord;
  // The publisher supplies a street and unit only. The owner address is separate.
  return {
    street_number: m[1],
    ...streetParts(m[2]),
    unit_identifier: u || null,
    city_name: null,
    state_code: 'MA',
    postal_code: null,
    plus_four_postal_code: null,
    country_code: 'US',
    county_name: 'Middlesex',
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const id = caps.find((c) => c.name === 'history')?.request
    .multiValueQueryString.map_lot[0]
  if (
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const used = new Set()
  async function read(name, q) {
    const req = caps.find((c) => c.name === name)?.request,
      actual = req?.multiValueQueryString
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      !actual ||
      Object.keys(actual).length !== Object.keys(q).length ||
      Object.keys(q).some(
        (k) => JSON.stringify(q[k]) !== JSON.stringify(actual[k]),
      )
    )
      throw Error('Unexpected Cambridge query')
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
    used.add(name)
    return JSON.parse(await readCapture(name))
  }
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_history',
    )
  }
  const rows = await read('history', query(id))
  const a = records(rows, id)
  const site = address(a)
  const code = clean(a.stateclasscode)
  const prop = { parcel_identifier: id, property_legal_description_text: null }
  if (/^102/.test(code)) {
    prop.property_type = 'Unit'
    prop.ownership_estate_type = 'Condominium'
  } else if (/^13[012]/.test(code)) prop.property_type = 'LandParcel'
  else if (
    Number(a.condition_yearbuilt) > 0 ||
    Number(a.buildingvalue) > 0 ||
    Number(a.interior_livingarea) > 0
  )
    prop.property_type = 'Building'
  else throw Error('Unclear property class')
  if (/^1\d\d/.test(code)) prop.property_usage_type = 'Residential'
  if (/^3\d\d/.test(code)) prop.property_usage_type = 'Commercial'
  if (/^4\d\d/.test(code)) prop.property_usage_type = 'Industrial'
  if (/^104/.test(code)) prop.structure_form = 'Duplex'
  else if (/^105/.test(code)) prop.structure_form = 'Triplex'
  else if (/^TOWNHSE-(END|MID)$/.test(clean(a.exterior_style)))
    prop.structure_form = 'TownhouseRowhouse'
  const year = Number(a.condition_yearbuilt)
  if (
    Number.isInteger(year) &&
    year >= 1600 &&
    year <= Number(a.yearofassessment)
  )
    prop.property_structure_built_year = year
  if (/^[1-9]\d*$/.test(a.interior_numunits))
    prop.number_of_units = Number(a.interior_numunits)
  if (clean(a.zoning) && !bad.test(clean(a.zoning)))
    prop.zoning = clean(a.zoning)
  if (/^[1-9]\d+$/.test(a.interior_livingarea))
    prop.livable_floor_area = a.interior_livingarea
  await emit('property', prop)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Cambridge assessments ' + id + '.json',
    original_url:
      url + '?map_lot=' + id + '&%24order=yearofassessment%20DESC&%24limit=101',
  })
  await link('property_has_file', 'property', 'file')
  const blank = (fields) =>
    Object.fromEntries(fields.split(' ').map((k) => [k, null]))
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (a.latitude != null || a.longitude != null) {
    const latitude = Number(a.latitude),
      longitude = Number(a.longitude)
    if (
      !(
        latitude > 42.3 &&
        latitude < 42.45 &&
        longitude > -71.2 &&
        longitude < -71.05
      )
    )
      throw invalidSourceRecord;
    if (
      a.coordinates &&
      (a.coordinates.type !== 'Point' ||
        !(
          Math.abs(a.coordinates.coordinates[0] - longitude) < 0.0001 &&
          Math.abs(a.coordinates.coordinates[1] - latitude) < 0.0001
        ))
    )
      throw invalidSourceRecord;
    await emit('geometry', { latitude, longitude })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (/^[1-9]\d*$/.test(a.landarea)) {
    await emit('lot', {
      ...blank(
        'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
      ),
      lot_area_sqft: Number(a.landarea),
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const structure = blank(
    'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
  )
  const stories = Number(a.exterior_numstories)
  if (stories > 0 && Number.isFinite(stories))
    structure.number_of_stories = stories
  const roof = ['Gable', 'Hip', 'Flat', 'Mansard', 'Gambrel', 'Shed'].find(
    (x) => x.toUpperCase() === clean(a.exterior_rooftype),
  )
  if (roof) structure.roof_design_type = roof
  if (/^(?:ASPAHLT|ASPHALT) SHINGL(E)?$/.test(clean(a.exterior_roofmaterial)))
    structure.roof_material_type = 'Shingle'
  if (clean(a.exterior_walltype) === 'WOOD SHINGLE')
    structure.exterior_wall_material_primary = 'Wood Siding'
  const style = [
    'Victorian',
    'Ranch',
    'Colonial',
    'Contemporary',
    'Farmhouse',
    'Tudor',
    'Craftsman',
  ].find((x) => x.toUpperCase() === clean(a.exterior_style))
  if (style) structure.architectural_style_type = style
  for (const prefix of ['finished', 'unfinished']) {
    const raw = a[prefix + 'basementgross']
    if (/^\d+(\.0+)?$/.test(raw))
      structure[prefix + '_basement_area'] = Number(raw)
  }
  if (Object.values(structure).some((x) => x != null)) {
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  const utility = blank(
    'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
  )
  if (clean(a.systems_centralair) === 'TRUE')
    utility.cooling_system_type = 'CentralAir'
  if (clean(a.systems_heatfuel) === 'GAS') utility.heating_system_type = 'Gas'
  const fuel = ['Oil', 'Electric', 'Propane', 'Kerosene', 'Wood'].find(
    (x) => x.toUpperCase() === clean(a.systems_heatfuel),
  )
  if (fuel) utility.heating_fuel_type = fuel
  if (Object.values(utility).some((x) => x != null)) {
    await emit('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }
  // Annual ownership can change. Only the latest roster describes the current assessment.
  const names = [...new Set([clean(a.owner_name), clean(a.owner_coownername)])]
  let mailing = false
  for (const [index, name] of names.entries()) {
    if (
      !name ||
      bad.test(name) ||
      /\b(?:TRUSTEE|TRS|TR|ET AL|ESTATE|TRUSTEES)\b/.test(name)
    )
      continue
    const m = /^([A-Z'-]{2,}), ([A-Z'-]{2,})(?: ([A-Z])\.?)?$/.exec(name)
    let type, value
    if (/\b(?:LLC|INC|CORP|COMPANY|LTD)\.?$/.test(name)) {
      type = 'company'
      value = { name, sunbiz_document_number: null }
    } else if (m) {
      type = 'person'
      const title = (x) =>
        x?.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase()) ||
        null
      value = {
        ...blank(
          'birth_date first_name last_name middle_name prefix_name suffix_name us_citizenship_status veteran_status',
        ),
        last_name: title(m[1]),
        first_name: title(m[2]),
        middle_name: title(m[3]),
      }
    } else continue
    const key = type + '_' + index
    await emit(type, value, key)
    await link(type + '_has_property', key, 'property')
    const mail = /^([1-9]\d*[A-Z]?) (.+)$/.exec(clean(a.owner_address))
    const city = clean(a.owner_city),
      state = clean(a.owner_state),
      zip = clean(a.owner_zip)
    if (
      !mailing &&
      mail &&
      (!clean(a.owner_address2) || clean(a.owner_address2) === 'NONE') &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      !bad.test(city) &&
      /^[A-Z]{2}$/.test(state) &&
      /^(?!00000)\d{5}(-\d{4})?$/.test(zip)
    ) {
      let street
      try {
        street = streetParts(mail[2])
      } catch {
        /* Retain unresolved owner mail in the extract. */
      }
      if (street) {
        await emit(
          'normalized_address',
          {
            country_code: 'US',
            state_code: state,
            city_name: city,
            postal_code: zip.slice(0, 5),
            plus_four_postal_code: zip.slice(6) || null,
            street_number: mail[1],
            ...street,
            unit_identifier: null,
            route_number: null,
          },
          'normalized_address_mail',
        )
        mailing = true
      }
    }
    if (mailing)
      await link(type + '_has_mailing_address', key, 'normalized_address_mail')
  }
  for (const r of rows) {
    const key = 'tax_' + r.yearofassessment
    function amount(v) {
      if (v == null) return null
      if (!/^\d+(?:\.0+)?$/.test(v) || !Number.isSafeInteger(Number(v)))
        throw Error('Invalid assessment')
      return Number(v)
    }
    if ([r.assessedvalue, r.landvalue, r.buildingvalue].every((v) => v == null))
      throw Error('Missing fiscal assessment')
    await emit(
      'tax',
      {
        tax_year: Number(r.yearofassessment),
        property_assessed_value_amount: amount(r.assessedvalue),
        property_building_amount: amount(r.buildingvalue),
        property_land_amount: amount(r.landvalue),
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      key,
    )
    await link('property_has_tax', 'property', key)
  }
  const events = sales(rows)

  for (const [i, event] of events.entries()) {
    const key = 'sales_history_' + i,
      name = 'allocation' + i
    const sale = { ownership_transfer_date: event.date }
    const q = allocation(event)
    if (q && unique(await read(name, q)))
      sale.purchase_price_amount = event.price
    await emit('sales_history', sale, key)
    await link('property_has_sales_history', 'property', key)
    if (q)
      await link(
        'sales_history_has_source_http_request',
        key,
        'source_http_request_' + name,
      )
    if (event.ref) {
      await emit('deed', event.ref, 'deed_' + i)
      await link('sales_history_has_deed', key, 'deed_' + i)
    }
  }
  if (caps.length !== used.size) throw Error('Unexpected capture')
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
