const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
const parcels = root + 'Parcels/FeatureServer/0/query'
const city = 'https://gismaps.oaklandca.gov/server/rest/services/Oakland_Parcels/MapServer/0/query'
const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const aliases = {
  AVENUE: 'AVE',
  STREET: 'ST',
  DRIVE: 'DR',
  ROAD: 'RD',
  LANE: 'LN',
  PLACE: 'PL',
  TERRACE: 'TER',
  COURT: 'CT',
  CIRCLE: 'CIR',
  BOULEVARD: 'BLVD',
  PARKWAY: 'PKWY',
  HIGHWAY: 'HWY',
  TRAIL: 'TRL',
}
function street(line) {
  const words = text(line).replace(/\./g, '').split(' ')
  const last = words.length - 1
  if (last > 0 && Object.hasOwn(aliases, words[last])) words[last] = aliases[words[last]]
  return words.join(' ')
}
function address(row) {
  const parts = street(row.SitusStreetName).split(' ')
  const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    parts.length > 1 &&
    /^(AVE|ST|DR|RD|TER|LN|CT|WAY|PL|BLVD|CIR|TRL|PKWY|CMN|PLZ|LOOP|SQ|HWY|PT|PATH|WALK|ROW|ALY|VW|CV|GLN|RDG|HTS|VIS|XING|EXPY|RUN|PARK|BND|HL|GRV|CRK)$/.test(
      parts[parts.length - 1],
    )
      ? parts.pop()
      : null
  const number = text(row.SitusStreetNumber),
    city = text(row.SitusCity),
    zip = text(row.SitusZip)
  if (!number || !parts.join(' ') || !city || !/^\d{5}$/.test(zip))
    throw Error('Incomplete Alameda situs')
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: text(row.SitusUnit) || null,
    route_number: null,
    city_name: city,
    county_name: 'Alameda',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: /^\d{4}$/.test(text(row.SitusZip_4)) ? text(row.SitusZip_4) : null,
  }
}

function checkSite(row, number, line, unit, city, zip) {
  if (
    text(number) !== text(row.SitusStreetNumber) ||
    street(line) !== street(row.SitusStreetName) ||
    text(unit) !== text(row.SitusUnit) ||
    text(city) !== text(row.SitusCity) ||
    text(zip) !== text(row.SitusZip)
  )
    throw Error('Conflicting property address or unit')
}
function propertyFor(row) {
  const value = {
    parcel_identifier: row.APN,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  // Assessor use labels SFR, 2plex/duplex and Condo-Res.
  if (['1100', '2200', '7300'].includes(row.UseCode)) {
    value.property_usage_type = 'Residential'
    if (row.UseCode === '2200') value.structure_form = 'Duplex'
    if (row.UseCode === '7300') value.property_type = 'Unit'
  }
  return value
}

// PC fields describe the assessor's building inventory, not a permit.
// Do not allocate aggregate floor area across several buildings.
function buildingInfo(b) {
  if (
    !b ||
    b.PC_NO_BUILDINGS !== 1 ||
    !/^\d{4}$/.test(text(b.PC_BLDG_YEAR)) ||
    +b.PC_BLDG_YEAR < 1700 ||
    +b.PC_BLDG_YEAR > new Date().getUTCFullYear() ||
    !(b.PC_BLDG_AREA > 0)
  )
    return null
  return {
    structure: {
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
      number_of_buildings: b.PC_NO_BUILDINGS,
      number_of_stories: b.PC_NO_STORIES > 0 ? b.PC_NO_STORIES : null,
    },
    // Building describes the completed enclosed improvement as a whole,
    // not the finish or livability of each room.
    layout: {
      flooring_material_type: null,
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
      space_type: 'Building',
      space_type_index: '1',
      is_finished: true,
      is_exterior: false,
      size_square_feet: b.PC_BLDG_AREA,
      total_area_sq_ft: b.PC_BLDG_AREA,
      built_year: +b.PC_BLDG_YEAR,
      building_number: 1,
    },
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  function request(name) {
    const matches = captures.filter((c) => c.name === name)
    if (matches.length !== 1) throw Error('Expected one capture ' + name)
    return matches[0].request
  }
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(name, value, origin, type = name) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + origin)
  }
  const id = /^APN='(\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?)'$/.exec(
    request('parcel').multiValueQueryString.where[0],
  )?.[1]
  if (
    !id ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    (input.parcel_id && input.parcel_id !== id)
  )
    throw Error('Parcel input mismatch')
  async function features(name, url, key) {
    const r = request(name)
    const d = JSON.parse(await readCapture(name))
    if (
      r.url !== url ||
      r.multiValueQueryString.where[0] !== key + "='" + id + "'" ||
      d.error ||
      d.exceededTransferLimit ||
      !Array.isArray(d.features) ||
      d.features.some((x) => text(x.attributes[key]) !== id)
    )
      throw Error('Invalid ' + name + ' response or parcel mismatch')
    await source(name)
    return d.features
  }
  const data = await features('parcel', parcels, 'APN')
  if (data.length !== 1) throw Error('Ambiguous Alameda parcel')
  const feature = data[0],
    row = feature.attributes
  if (row.PrintParcel !== id || row.APN_SORT !== row.SortParcel || row.APN !== id)
    throw Error('Print parcel mismatch')
  const site = address(row)
  if (
    !site.unit_identifier &&
    text(row.SitusAddress) !==
      text([row.SitusStreetNumber, row.SitusStreetName, row.SitusCity, row.SitusZip].join(' '))
  )
    throw Error('Conflicting county situs')
  await emit('normalized_address', site, 'parcel')

  await emit('parcel', { parcel_identifier: id }, 'parcel')

  const property = propertyFor(row)
  let b
  if (site.city_name === 'OAKLAND') {
    const buildings = await features('building', city, 'PRINTPARCEL')
    if (buildings.length > 1) throw Error('Ambiguous city parcel')
    b = buildings[0]?.attributes
    if (b) {
      if (
        text(b.FORMAT_PARCEL) !== id ||
        b.SORTPARCEL !== row.SortParcel ||
        text(b.USE_CODE) !== text(row.UseCode)
      )
        throw Error('City APN mismatch')
      checkSite(
        row,
        b.SITUS_HOUSE_NUMBER_A,
        b.SITUS_STREET_NAME,
        b.SITUS_UNIT,
        b.SITUS_CITY,
        b.SITUS_ZIP_CODE_5,
      )
      if (b.PC_NO_UNITS > 0) property.number_of_units = b.PC_NO_UNITS
    }
  }
  const info = buildingInfo(b)
  if (info) {
    property.property_structure_built_year = info.layout.built_year
    property.build_status = 'Improved'
  }

  await emit('property', property, 'parcel')

  if (b) await link('property_has_source_http_request', 'property', 'source_http_request_building')
  if (info) {
    await emit('structure', info.structure, 'building')
    await emit('layout', info.layout, 'building')
  }
  if (!info) throw Error('No single assessed building with recorded year and area')
  await emit(
    'property_improvement',
    {
      improvement_type:
        property.property_usage_type === 'Residential'
          ? 'ResidentialConstruction'
          : 'GeneralBuilding',
      improvement_status: 'Completed',
      completion_date: null,
      contractor_type: null,
    },
    'building',
  )
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_structure', 'property_improvement', 'structure')
  await link('property_improvement_has_layout', 'property_improvement', 'layout')
}
