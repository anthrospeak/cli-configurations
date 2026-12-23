var SUFFIX_CODES = new Set(
  'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(
    ' ',
  ),
);
var SUFFIX_WORDS = {
  ALLEY: 'Aly',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BEND: 'Bnd',
  BLUFF: 'Blf',
  BOULEVARD: 'Blvd',
  BRANCH: 'Br',
  BRIDGE: 'Brg',
  BROOK: 'Brk',
  BYPASS: 'Byp',
  CANYON: 'Cyn',
  CAUSEWAY: 'Cswy',
  CENTER: 'Ctr',
  CIRCLE: 'Cir',
  CLIFF: 'Clf',
  CLUB: 'Clb',
  COMMON: 'Cmn',
  CORNER: 'Cor',
  COURSE: 'Crse',
  COURT: 'Ct',
  COURTS: 'Cts',
  COVE: 'Cv',
  CREEK: 'Crk',
  CRESCENT: 'Cres',
  CREST: 'Crst',
  CROSSING: 'Xing',
  CROSSROAD: 'Xrd',
  CURVE: 'Curv',
  DALE: 'Dl',
  DRIVE: 'Dr',
  ESTATE: 'Est',
  ESTATES: 'Ests',
  EXPRESSWAY: 'Expy',
  EXTENSION: 'Ext',
  FALLS: 'Fls',
  FERRY: 'Fry',
  FIELD: 'Fld',
  FIELDS: 'Flds',
  FLAT: 'Flt',
  FLATS: 'Flts',
  FOREST: 'Frst',
  FORGE: 'Frg',
  FORK: 'Frk',
  FORT: 'Ft',
  FREEWAY: 'Fwy',
  GARDEN: 'Gdn',
  GARDENS: 'Gdns',
  GATEWAY: 'Gtwy',
  GLEN: 'Gln',
  GREEN: 'Grn',
  GROVE: 'Grv',
  HARBOR: 'Hbr',
  HAVEN: 'Hvn',
  HEIGHTS: 'Hts',
  HIGHWAY: 'Hwy',
  HILL: 'Hl',
  HILLS: 'Hls',
  HOLLOW: 'Holw',
  INLET: 'Inlt',
  ISLAND: 'Is',
  JUNCTION: 'Jct',
  KEY: 'Ky',
  KNOLL: 'Knl',
  LAKE: 'Lk',
  LAKES: 'Lks',
  LANDING: 'Lndg',
  LANE: 'Ln',
  LODGE: 'Ldg',
  MANOR: 'Mnr',
  MEADOW: 'Mdw',
  MEADOWS: 'Mdws',
  MILL: 'Ml',
  MOUNT: 'Mt',
  MOUNTAIN: 'Mtn',
  ORCHARD: 'Orch',
  PARKWAY: 'Pkwy',
  PASSAGE: 'Psge',
  PINES: 'Pnes',
  PLACE: 'Pl',
  PLAIN: 'Pln',
  PLAINS: 'Plns',
  PLAZA: 'Plz',
  POINT: 'Pt',
  POINTE: 'Pt',
  PORT: 'Prt',
  PRAIRIE: 'Pr',
  RANCH: 'Rnch',
  RAPIDS: 'Rpds',
  REST: 'Rst',
  RIDGE: 'Rdg',
  RIVER: 'Riv',
  ROAD: 'Rd',
  ROUTE: 'Rte',
  SHOAL: 'Shl',
  SHORE: 'Shr',
  SHORES: 'Shrs',
  SKYWAY: 'Skwy',
  SPRING: 'Spg',
  SPRINGS: 'Spgs',
  SQUARE: 'Sq',
  STATION: 'Sta',
  STREAM: 'Strm',
  STREET: 'St',
  SUMMIT: 'Smt',
  TERRACE: 'Ter',
  TRACE: 'Trce',
  TRAIL: 'Trl',
  TRAILER: 'Trlr',
  TUNNEL: 'Tunl',
  TURNPIKE: 'Tpke',
  VALLEY: 'Vly',
  VIEW: 'Vw',
  VILLAGE: 'Vlg',
  VILLE: 'Vl',
  VISTA: 'Vis',
  WY: 'Way',
  BLV: 'Blvd',
};
var suffixOf = (word) => {
  const w = word.replace(/\.$/, '').toUpperCase();
  const code = w.charAt(0) + w.slice(1).toLowerCase();
  return SUFFIX_WORDS[w] ?? (SUFFIX_CODES.has(code) ? code : null);
};
// Parse only situs/collateral fields. Keep directionals, units and ZIP+4 distinct.
function address(row) {
  if (typeof row.SitusStreet !== 'string' || typeof row.situsCity !== 'string') return null
  const street = row.SitusStreet?.trim().toUpperCase().replace(/\./g, '').replace(/\s+/g, ' ') || ''
  const city = row.situsCity?.trim().toUpperCase().replace(/\./g, '').replace(/\s+/g, ' ').replace(/^ST CLOUD$/, 'SAINT CLOUD')
  const zip = /^(3\d{4})(?:-?(\d{4}))?$/.exec(String(row.situsZip || '').trim())
  const parts = street.replace(/\s*#\s*/g, ' # ').trim().split(/\s+/)
  const number = parts.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !zip || !city || !/^[A-Z][A-Z '-]+$/.test(city) ||
      /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|TBD|NONE|NULL|UNADDRESSED)\b/.test(street + ' ' + city)) {
    return null
  }
  const dirs = { NORTH:'N', SOUTH:'S', EAST:'E', WEST:'W', NORTHEAST:'NE', NORTHWEST:'NW', SOUTHEAST:'SE', SOUTHWEST:'SW' }
  const dir = s => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : dirs[s]
  let unit = null
  const marker = parts.findIndex(s => /^(?:APT|APARTMENT|UNIT|STE|SUITE|#|LOT|BLDG|NO)$/.test(s))
  if (marker >= 0) {
    const tail = parts.splice(marker)
    tail.shift()
    if (tail[0] === '#') tail.shift()
    if (tail.length !== 1 || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(tail[0])) return null
    unit = tail[0]
  } else if (parts.length > 2 && suffixOf(parts.at(-2)) && !dir(parts.at(-1)) &&
             /^(?:[A-Z]|[A-Z]?\d+[A-Z]?(?:-\w+)?)$/.test(parts.at(-1))) {
    unit = parts.pop()
  }
  const post = parts.length > 2 && dir(parts.at(-1)) ? dir(parts.pop()) : null
  const suffix = parts.length > 1 ? suffixOf(parts.at(-1)) : null
  if (suffix) parts.pop()
  const pre = parts.length > 1 && dir(parts[0]) ? dir(parts.shift()) : null
  const name = parts.join(' ')
  if (!/[A-Z]/.test(name) || !/^[A-Z0-9 '-]+$/.test(name) || parts.some(s => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s)) ||
      /^(?:NA|N A|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED)$/.test(name) ||
      (!suffix && parts.length > 1 && suffixOf(parts.at(-2)) && !/^(?:HWY|HIGHWAY|ROUTE|RTE|ROAD|RD)$/.test(parts.at(-2)))) {
    return null
  }
  return {
    street_number: number, street_name: name,
    street_pre_directional_text: pre, street_post_directional_text: post,
    street_suffix_type: suffix, unit_identifier: unit, route_number: null,
    city_name: city, postal_code: zip[1], plus_four_postal_code: zip[2] || null,
    county_name: 'Osceola', state_code: 'FL', country_code: 'US',
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const [roll] = input.captures.captures
  if (input.captures.captures.length !== 1 || roll?.name !== 'roll' ||
      roll.request?.method !== 'GET' ||
      roll.request.url !== 'https://files.property-appraiser.org/web/client/pubshares/98FxL5Uqq3SVfbfVhRyost' ||
      roll.provenance?.member !== 'IT/NAL.csv' || roll.provenance.source_id !== 'nal')
    return reject('INVALID_ROLL_SOURCE')
  let row
  try { row = JSON.parse(await readCapture('roll')) }
  catch (error) {
    if (error instanceof SyntaxError) return reject('INVALID_ROLL_JSON')
    throw error
  }
  const fields = ('CountyNumber Strap FileType AssessmentYear NumBldg ActYrBlt EffYrBlt NumResUnits ' +
    'Section Twnshp Range SitusAddr1 SitusCity SitusZip').split(' ')
  if (!row || Object.keys(row).length !== fields.length ||
      !fields.every(k => typeof row[k] === 'string') ||
      row.CountyNumber !== '59' || row.FileType !== 'R' || row.AssessmentYear !== '2026')
    return reject('INVALID_ROLL_ROW')
  const id = row.Strap
  if (!/^\d{6}[A-Z0-9]{12}$/.test(id) || /^0+$/.test(id) ||
      input.parcel?.parcel_identifier !== id || input.captures.request_identifier !== id)
    return reject('PARCEL_IDENTIFIER_MISMATCH')
  if (row.Section !== id.slice(0, 2) || row.Twnshp !== id.slice(2, 4) || row.Range !== id.slice(4, 6))
    return reject('INCONSISTENT_LOCATION')
  const situs = address({ SitusStreet: row.SitusAddr1, situsCity: row.SitusCity, situsZip: row.SitusZip })
  if (!situs || situs.city_name === 'OSCEOLA COUNTY' || situs.city_name === 'SAIINT CLOUD')
    return reject('INVALID_SITUS')
  // Blank building counts do not prove that a parcel is vacant. The export
  // does not supply the appraiser's detailed use descriptions.
  if (!/^[1-9]\d*$/.test(row.NumBldg) || !Number.isSafeInteger(Number(row.NumBldg)))
    return reject('UNSUPPORTED_PROPERTY_CLASSIFICATION')
  if ((row.NumResUnits && (!/^\d+$/.test(row.NumResUnits) || !Number.isSafeInteger(Number(row.NumResUnits)))) ||
      [row.ActYrBlt, row.EffYrBlt].some(y => y && (!/^[1-9]\d{3}$/.test(y) || y > row.AssessmentYear)))
    return reject('INVALID_STRUCTURE')
  const count = value => value ? Number(value) : null
  await writeJson('source_http_request', roll.request)
  await writeJson('parcel', { parcel_identifier: id })
  await writeJson('property', {
    parcel_identifier: id, property_type: 'Building',
    property_legal_description_text: null, subdivision: null,
    property_structure_built_year: count(row.ActYrBlt),
    property_effective_built_year: count(row.EffYrBlt),
    number_of_units: count(row.NumResUnits),
  })
  await writeJson('normalized_address', situs)
  await writeJson('location', {
    latitude: null, longitude: null, block: null, lot: null,
    section: row.Section, township: row.Twnshp, range: row.Range,
  })
  await writeJson('structure', {
    number_of_buildings: count(row.NumBldg),
    architectural_style_type: null, attachment_type: null, exterior_wall_material_primary: null,
    exterior_wall_material_secondary: null, exterior_wall_condition: null,
    exterior_wall_insulation_type: null, flooring_material_primary: null,
    flooring_material_secondary: null, subfloor_material: null, flooring_condition: null,
    interior_wall_structure_material: null, interior_wall_surface_material_primary: null,
    interior_wall_surface_material_secondary: null, interior_wall_finish_primary: null,
    interior_wall_finish_secondary: null, interior_wall_condition: null,
    roof_covering_material: null, roof_underlayment_type: null, roof_structure_material: null,
    roof_design_type: null, roof_condition: null, roof_age_years: null, gutters_material: null,
    gutters_condition: null, roof_material_type: null, foundation_type: null,
    foundation_material: null, foundation_waterproofing: null, foundation_condition: null,
    ceiling_structure_material: null, ceiling_surface_material: null, ceiling_insulation_type: null,
    ceiling_height_average: null, ceiling_condition: null, exterior_door_material: null,
    interior_door_material: null, window_frame_material: null, window_glazing_type: null,
    window_operation_type: null, window_screen_material: null, primary_framing_material: null,
    secondary_framing_material: null, structural_damage_indicators: null,
  })
  for (const name of ['parcel', 'address', 'location', 'structure']) {
    await writeRelationship({
      type: 'property_has_' + name, name: 'rel_' + name,
      from: 'property', to: name === 'address' ? 'normalized_address' : name,
    })
  }
  for (const from of ['property', 'parcel', 'normalized_address', 'location', 'structure']) {
    await writeRelationship({
      type: from + '_has_source_http_request', name: 'rel_source_' + from,
      from, to: 'source_http_request',
    })
  }
  if (input.capture_documents) {
    await writeRelationship({
      type: 'source_http_request_has_source_document', name: 'rel_document',
      from: 'source_http_request', to: input.capture_documents.roll,
    })
  }
}
