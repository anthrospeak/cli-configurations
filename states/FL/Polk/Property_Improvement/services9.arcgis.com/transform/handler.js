export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = input.captures.captures.find(c => c.name === 'parcel').request
  const { features, exceededTransferLimit } = JSON.parse(await readCapture('parcel'))
  const row = features[0].attributes
  const id = row.PARCEL_ID
  if (exceededTransferLimit || typeof id !== 'string' || /^0+$/.test(id) || features.length !== 1 || +row.CO_NO !== 63 || !/^\d{18}$/.test(id) ||
      request.multiValueQueryString.where[0] !== "CO_NO=63 AND PARCEL_ID='" + id + "'") {
    throw Error('Parcel mismatch')
  }
  // DOR 001 is single family. The roll reports a building year, not a permit or completion day.
  if (row.DOR_UC !== '001' || +row.NO_BULDNG !== 1 || !(row.TOT_LVG_AR > 0) ||
      !Number.isInteger(row.ASMNT_YR) || !Number.isFinite(row.TOT_LVG_AR) || !Number.isInteger(row.ACT_YR_BLT) || row.ACT_YR_BLT < 1800 || !(row.ACT_YR_BLT <= row.ASMNT_YR)) {
    throw Error('Expected one single-family building with an actual year built and living area')
  }
  if (!row.PHY_ADDR1 || !row.PHY_CITY) throw Error('Missing physical site')
  const site = address([row.PHY_ADDR1, row.PHY_ADDR2].filter(Boolean).join(' '), row.PHY_CITY + ' FL ' + row.PHY_ZIPCD)
  if (!site.street_number || !site.street_name || !site.postal_code) throw Error('Incomplete building address')
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  await writeJson('address', site)
  await writeJson('parcel', { parcel_identifier: id })
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'Building',
    property_legal_description_text: row.S_LEGAL?.trim() || null,
    property_usage_type: 'Residential',
    build_status: 'Improved',
    subdivision: /^(.+?)\s+PB\s+\d+\b/i.exec(row.S_LEGAL?.trim())?.[1],
    livable_floor_area: String(row.TOT_LVG_AR),
    property_structure_built_year: row.ACT_YR_BLT,
  })
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  })
  await writeJson('structure', buildingStructure(+row.NO_BULDNG))
  await link('property_improvement_has_structure', 'property_improvement', 'structure')
  await link('property_improvement_has_address', 'property_improvement', 'address')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  for (const entity of ['property_improvement', 'parcel', 'property', 'structure']) {
    await link(entity + '_has_source_http_request', entity, 'source_http_request')
  }
}

// Each handler is shipped alone. Preserve street directionals and explicit unit identifiers.
function address(line, cityZip) {
  const city = /^([A-Z][A-Z .'-]*?)[ ,]+(?:FL|FLORIDA)[ ,]+(\d{5})(?:-(\d{4}))?$/.exec(cityZip.trim().toUpperCase())
  let street = line.toUpperCase().trim().replace(/\s+/g, ' ').replace(/\.(?= |$)/g, '')
  const unit = /[ ,]+(?:(?:APT|APARTMENT|UNIT|SUITE|STE|LOT|BLDG|BUILDING)(?:\s+#?\s*|#|(?=\d))|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(street)
  if (unit) street = street.slice(0, unit.index)
  if (!city || !/^3[2-4]\d{3}$/.test(city[2]) || !/^\d+[A-Z]?(?:-\d+)? [A-Z\d '&-]+$/.test(street) ||
      /\b(?:UNKNOWN|NONE|UNASSIGNED|UNAVAILABLE|TBD|VACANT|UNNAMED|ADDRESS|APT|UNIT|SUITE|STE|LOT|BLDG|BUILDING)\b/.test(street) ||
      /^(?:NULL|NONE|UNKNOWN|TBD|UNAVAILABLE)$/.test(city[1])) throw Error('Missing or ambiguous Polk property address')
  const parts = street.split(' ')
  const number = parts.shift()
  const directions = {N:'N',S:'S',E:'E',W:'W',NE:'NE',NW:'NW',SE:'SE',SW:'SW',NORTH:'N',SOUTH:'S',EAST:'E',WEST:'W'}
  const suffixes = {
    STREET:'St', AVENUE:'Ave', BOULEVARD:'Blvd', CIRCLE:'Cir', COURT:'Ct', DRIVE:'Dr', HIGHWAY:'Hwy',
    LANE:'Ln', PARKWAY:'Pkwy', PLACE:'Pl', ROAD:'Rd', TERRACE:'Ter', TRAIL:'Trl', WAY:'Way', LOOP:'Loop',
    CROSSING:'Xing', POINT:'Pt', RIDGE:'Rdg', SQUARE:'Sq', COVE:'Cv', PASS:'Pass', RUN:'Run', PATH:'Path',
    WALK:'Walk', BEND:'Bnd', TRACE:'Trce', EXPRESSWAY:'Expy', PLAZA:'Plz', GARDENS:'Gdns', GROVE:'Grv'
  }
  for (const code of Object.values(suffixes)) suffixes[code.toUpperCase()] = code
  const post = parts.length > 2 && directions[parts.at(-1)] ? directions[parts.pop()] : null
  const suffix = parts.length > 1 && suffixes[parts.at(-1)] ? suffixes[parts.pop()] : null
  const pre = parts.length > 1 && directions[parts[0]] ? directions[parts.shift()] : null
  const name = parts.join(' ')
  if (!parseInt(number,10) || !/[A-Z]/.test(name) || /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
      /\b(?:RD|ST|LN|DR|AVE|CT|BLVD|ROAD|DRIVE|STREET) \d+[A-Z]?$/.test(name) && !/^(?:STATE|COUNTY|US) /.test(name))
    throw Error('Incomplete or ambiguous street or unit')
  return {
    county_name: 'Polk', state_code: 'FL', country_code: 'US',
    city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] || null,
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix, unit_identifier: unit?.[1] || null, route_number: null,
  }
}

function buildingStructure(count) {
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
    number_of_buildings: count,
  }
}
