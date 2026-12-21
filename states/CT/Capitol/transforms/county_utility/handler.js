const url =
  'https://utility.arcgis.com/usrsvcs/servers/8b4937b538f14e838c08ed86838c493b/rest/services/OpenData_Community/MapServer/42/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const bad =
  /\b(?:N\/A|NONE|NULL|UNASSIGNED|UNK|UNKNOWN|NA|VACANT|UNNAMED|VARIOUS|MULTIPLE|NOT AVAILABLE|NO ADDRESS|NO STREET|TBD|UNAVAILABLE|PENDING|UNDETERMINED|NOT ASSIGNED|NOT APPLICABLE|UNDEFINED|NO NAME|PO BOX|TEST)\b/
function address(line, place, postal, unit) {
  let street = clean(line),
    city = clean(place),
    zip = clean(postal),
    u = clean(unit)
  if (
    bad.test(street + ' ' + city + ' ' + u) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^06\d{3}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  const extra = street.match(
    / (?:APT\.? *#? *|UNIT *#? *|SUITE *#? *|STE *#? *|# *)([A-Z0-9-]+)$/,
  )
  if (extra) {
    if (u && u !== extra[1]) throw Error('Unit conflict')
    u = extra[1]
    street = street.slice(0, -extra[0].length)
  }
  if (
    u &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(u) ||
      /^0+$|^(?:APT|UNIT|SUITE|REAR|STE)$/.test(u))
  )
    throw invalidSourceRecord;
  const tokens = street.replace(/\./g, '').split(' '),
    number = tokens.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AV: 'Ave',
    AVE: 'Ave',
    AVENUE: 'Ave',
    DR: 'Dr',
    DRIVE: 'Dr',
    LN: 'Ln',
    LANE: 'Ln',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CT: 'Ct',
    COURT: 'Ct',
    PL: 'Pl',
    PLACE: 'Pl',
    TER: 'Ter',
    TERRACE: 'Ter',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    WAY: 'Way',
    PKWY: 'Pkwy',
    PARKWAY: 'Pkwy',
    HWY: 'Hwy',
    HIGHWAY: 'Hwy',
    TPKE: 'Tpke',
    TURNPIKE: 'Tpke',
    TRL: 'Trl',
    TRAIL: 'Trl',
    SQ: 'Sq',
    SQUARE: 'Sq',
    EXT: 'Ext',
    PATH: 'Path',
    PIKE: 'Pike',
  }[tokens.pop()]
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|FLOOR|BLDG|REAR|LOT|ST|RD|AVE|DR|LN|CT)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Capitol Planning Region',
    state_code: 'CT',
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
  }
}

// City of Hartford, Parcels with Property Owners (map layer 42).
function query(id) {
  if (typeof id !== 'string' || !/^\d{9}$/.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["PARCELNUMBER='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function count(j) {
  if (
    j.error ||
    j.exceededTransferLimit ||
    !Number.isSafeInteger(j.count) ||
    j.count < 1
  )
    throw Error('Invalid allocation response')
  return j.count
}
function parse(j, id) {
  if (
    j.error ||
    j.exceededTransferLimit ||
    !Array.isArray(j.features) ||
    j.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = j.features[0].attributes
  if (
    a.CODE !== 'PIN' ||
    a.GIS_PIN !== id ||
    a.PARCELNUMBER !== id ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0 ||
    a.CardNumber !== 1 ||
    clean(a.StreetNumberTo) ||
    !clean(a.StreetNumberFrom) ||
    !clean(a.StreetName)
  )
    throw invalidSourceRecord;
  // City, State and Zip10 belong to the owner mailing block.
  const site = address(
    a.StreetNumberFrom + ' ' + a.StreetName,
    null,
    null,
    a.CondoNumber,
  )
  const use = clean(a.LUCDescription)
  if (
    !/^RESIDENTIAL /.test(use) ||
    (/CONDO/.test(use) && !site.unit_identifier) ||
    !(
      a.YearBuilt >= 1600 &&
      a.YearBuilt <= 2100 &&
      Number.isInteger(a.YearBuilt)
    )
  )
    throw invalidSourceRecord;
  const prop = {
    parcel_identifier: a.PARCELNUMBER,
    property_type: site.unit_identifier ? 'Unit' : 'Building',
    property_usage_type: 'Residential',
    property_structure_built_year: a.YearBuilt,
    property_legal_description_text: null,
  }
  if (clean(a.Zoning) && !bad.test(clean(a.Zoning)))
    prop.zoning = clean(a.Zoning)
  if (Number.isSafeInteger(a.LivingUnits) && a.LivingUnits > 0)
    prop.number_of_units = a.LivingUnits
  if (a.BldgType === 'RowTownhouse') prop.structure_form = 'TownhouseRowhouse'
  if (/CONDO/.test(use)) prop.ownership_estate_type = 'Condominium'
  const sales = []
  if (a.LastSaleDate != null) {
    if (!Number.isSafeInteger(a.LastSaleDate) || a.LastSaleDate % 86400000)
      throw Error('Invalid transfer date')
    const iso = new Date(a.LastSaleDate).toISOString().slice(0, 10),
      price = a.LastSalePrice
    if (
      iso < '1700' ||
      iso > '2100' ||
      ['1899-12-30', '1899-12-31', '1900-01-01', '1970-01-01'].includes(iso)
    )
      throw Error('Invalid transfer date')
    if (price != null && (!Number.isFinite(price) || price < 0))
      throw invalidSourceRecord;
    let filter
    const ref = clean(a.LegalRef).match(/^(\d+)[ \/-](\d+)$/)
    const deed =
      ref && +ref[1] && +ref[2] ? { book: ref[1], page: ref[2] } : null
    if (
      price > 1 &&
      !/MULTI|ASSEMBL|BULK|PACKAGE|PORTFOLIO/.test(clean(a.LastSalecode))
    ) {
      const clauses = [
        "(LastSaleDate=DATE '" + iso + "' AND LastSalePrice=" + price + ')',
      ]
      if (deed)
        clauses.push(
          'LegalRef IN (' +
            [' ', '-', '/']
              .map((s) => "'" + ref[1] + s + ref[2] + "'")
              .join(',') +
            ')',
        )
      filter = {
        where: [clauses.join(' OR ')],
        returnCountOnly: ['true'],
        f: ['json'],
      }
    }
    sales.push({ iso, price, filter, deed })
  }
  return { site, prop, sales, a }
}

async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, obj, key = type) {
    await writeJson(key, obj)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_source',
    )
  }
  async function evidence(name, req) {
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }

  const used = new Set()
  async function read(name, expected) {
    const req = caps.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString
    if (
      !q ||
      req.method !== 'GET' ||
      req.url !== url ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(
        (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
      )
    )
      throw Error('Conflicting source request')
    used.add(name)
    await evidence(name, req)
    return JSON.parse(await readCapture(name))
  }
  const id = caps
    .find((c) => c.name === 'source')
    ?.request.multiValueQueryString?.where?.[0]?.match(/='([^']+)'$/)?.[1]
  if (
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const { a, site, prop, sales } = parse(await read('source', query(id)), id)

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
  const params = Object.entries(query(id))
    .map(
      ([k, [v]]) =>
        k +
        '=' +
        encodeURIComponent(v).replace(/'/g, '%27').replace(/[*]/g, '%2A'),
    )
    .join('&')
  await emit('file', {
    name: 'Parcel ' + id + '.json',
    original_url: url + '?' + params,
  })
  await link('property_has_file', 'property', 'file')

  await emit('parcel', { parcel_identifier: prop.parcel_identifier })
  await link('property_has_parcel', 'property', 'parcel')
  const data = JSON.parse(await readCapture('source')),
    rings = data.features[0].geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || !rings?.length)
    throw invalidSourceRecord;
  if (rings.length === 1) {
    const ring = rings[0]
    if (
      ring.length < 4 ||
      String(ring[0]) !== String(ring.at(-1)) ||
      new Set(ring.map(String)).size < 3 ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < -73 ||
          x > -72 ||
          y < 41.4 ||
          y > 42.1,
      )
    )
      throw invalidSourceRecord;
    await emit('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const structure = {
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
  const utility = {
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
  const person = {
    birth_date: null,
    first_name: null,
    last_name: null,
    middle_name: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
  const layout = {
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
  const hasLayout =
    a.GrossBuiltArea > 0 &&
    Number.isFinite(a.GrossBuiltArea) &&
    Number.isFinite(a.TotFinishdArea) &&
    a.TotFinishdArea >= 0
  if (hasLayout) {
    const building = {
      ...layout,
      space_type: 'Building',
      space_type_index: '1',
      built_year: a.YearBuilt,
      is_finished: a.TotFinishdArea === a.GrossBuiltArea,
      is_exterior: false,
      size_square_feet: a.GrossBuiltArea,
    }
    if (Number.isInteger(a.GrossBuiltArea))
      building.total_area_sq_ft = a.GrossBuiltArea
    await emit('layout', building, 'layout_building')
    await link('property_has_layout', 'property', 'layout_building')
    if (a.TotFinishdArea > 0 && a.TotFinishdArea < a.GrossBuiltArea) {
      await emit(
        'layout',
        {
          ...layout,
          space_type: 'Living Area',
          space_type_index: '1',
          size_square_feet: a.TotFinishdArea,
          is_finished: true,
          is_exterior: false,
        },
        'layout_finished',
      )
      await link('property_has_layout', 'property', 'layout_finished')
      await link('layout_has_layout', 'layout_building', 'layout_finished')
    }
    if (Number.isSafeInteger(a.Bedrooms) && a.Bedrooms > 0 && a.Bedrooms <= 100)
      for (let i = 1; i <= a.Bedrooms; i++) {
        const key = 'layout_bedroom_' + i
        await emit(
          'layout',
          {
            ...layout,
            space_type: 'Bedroom',
            space_type_index: String(i),
            is_finished: true,
            is_exterior: false,
          },
          key,
        )
        await link('property_has_layout', 'property', key)
        await link('layout_has_layout', 'layout_building', key)
      }
  }
  if (/^[1-9]\d*(?:\.\d+)?$/.test(a.StoryHeight))
    structure.number_of_stories = Number(a.StoryHeight)
  if (
    ['Ranch', 'Colonial', 'Tudor', 'Contemporary', 'Victorian'].includes(
      a.BldgType,
    )
  )
    structure.architectural_style_type = a.BldgType
  if (['Wood Frame', 'Steel Frame', 'Concrete Block'].includes(a.BldgFrameType))
    structure.primary_framing_material = a.BldgFrameType
  if (['DRYWALL', 'PLASTER'].includes(a.PrimIntWall))
    structure.interior_wall_surface_material_primary =
      a.PrimIntWall === 'DRYWALL' ? 'Drywall' : 'Plaster'
  if (Object.values(structure).some((v) => v != null)) {
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
    if (hasLayout)
      await link('layout_has_structure', 'layout_building', 'structure')
  }
  if (a.PrimHeatFuelDesc === 'Oil') utility.heating_fuel_type = 'Oil'
  if (a.PrimHeatFuelDesc === 'Gas') utility.heating_system_type = 'Gas'
  if (utility.heating_fuel_type || utility.heating_system_type) {
    await emit('utility', utility)
    await link('property_has_utility', 'property', 'utility')
    if (hasLayout)
      await link('layout_has_utility', 'layout_building', 'utility')
  }
  const title = (s) =>
    s?.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase()) || null
  let mailing
  for (let i = 1; i <= 3; i++) {
    const given = clean(a['Owner' + i + 'FName']),
      surname = clean(a['Owner' + i + 'Last'])
    if (
      i === 1 &&
      !clean(a.OwnerFullName).startsWith(surname + ' ' + given) &&
      !clean(a.OwnerFullName).startsWith(given + ' ' + surname)
    )
      continue
    const m = given.match(/^([A-Z'-]{2,})(?: ([A-Z])\.?)?$/)
    if (
      !m ||
      !/^[A-Z][A-Z'-]+$/.test(surname) ||
      bad.test(given + ' ' + surname) ||
      /\b(?:CURRENT|OWNER|TRUST|TRUSTEE|LLC|ESTATE|INC|CORP|COMPANY|ASSOCIATES|PARTNERS|HOLDINGS|PROPERTIES|REALTY|BANK|CITY|STATE|CHURCH)\b/.test(
        given + ' ' + surname,
      )
    )
      continue
    const key = 'person_' + i
    await emit(
      'person',
      {
        ...person,
        first_name: title(m[1]),
        last_name: title(surname),
        middle_name: title(m[2]),
      },
      key,
    )
    await link('person_has_property', key, 'property')
    if (
      i === 1 &&
      !clean(a.MailingAddress2) &&
      !clean(a.MailingStreet) &&
      /^[A-Z]{2}$/.test(clean(a.State)) &&
      clean(a.City) &&
      /^\d{5}(?:-\d{4})?$/.test(clean(a.Zip10).replace(/-$/, ''))
    ) {
      const z = clean(a.Zip10).replace(/-$/, '')
      try {
        mailing = address(a.MailingAddress1, a.City, null)
        delete mailing.county_name
        mailing.state_code = clean(a.State)
        mailing.postal_code = z.slice(0, 5)
        mailing.plus_four_postal_code = z.slice(6) || null
      } catch {
        /* Keep non-street mailing addresses in the source. */
      }
      if (mailing) {
        await emit('normalized_address', mailing, 'normalized_address_mailing')
        await link(
          'person_has_mailing_address',
          key,
          'normalized_address_mailing',
        )
      }
    }
  }

  for (const [i, s] of sales.entries()) {
    const value = { ownership_transfer_date: s.iso },
      key = 'sales_history_' + i,
      check = 'allocation' + i
    if (s.filter && count(await read(check, s.filter)) === 1)
      value.purchase_price_amount = s.price
    await emit('sales_history', value, key)
    await link('property_has_sales_history', 'property', key)
    if (s.filter)
      await link(
        'sales_history_has_source_http_request',
        key,
        'source_http_request_' + check,
      )

    if (s.deed) {
      await emit('deed', s.deed)
      await link('deed_has_file', 'deed', 'file')
      await link('sales_history_has_deed', key, 'deed')
    }
  }

  if (used.size !== caps.length) throw Error('Unexpected capture')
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
