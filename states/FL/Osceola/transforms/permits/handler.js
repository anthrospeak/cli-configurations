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

function permitType(row) {
  const types = {
    Electrical: 'Electrical', Mechanical: 'MechanicalHVAC', Plumbing: 'Plumbing',
    Roofing: 'Roofing', Gas: 'GasInstallation', Fence: 'Fencing', Irrigation: 'LandscapeIrrigation',
    Addition: 'BuildingAddition', Dock: 'DockAndShore', 'Boat Dock': 'DockAndShore',
    Windows: 'ExteriorOpeningsAndFinishes', Doors: 'ExteriorOpeningsAndFinishes',
    'Screen Room': 'ScreenEnclosure', Shutters: 'ShutterAwning', Awning: 'ShutterAwning',
    'Mobile Home': 'MobileHomeRV', RV: 'MobileHomeRV',
  }
  if (Object.hasOwn(types, row.SubType)) return types[row.SubType]
  if (/^Solar\b/.test(row.SubType)) return 'Solar'
  if (/^(Above Ground )?(Pool|Spa|Pool and Spa)$/.test(row.SubType)) return 'PoolSpaInstallation'
  if (/^(?:New|Single Family|Townhouse|Multi Family|Building|Alteration)$/.test(row.SubType)) {
    if (row.Permit_For === 'Residential') return 'ResidentialConstruction'
    if (row.Permit_For === 'Commercial') return 'CommercialConstruction'
  }
  return null
}

function structure(stories) {
  return {
    number_of_stories: stories,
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
  }
}

function parseCapture(text) {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const result = parseCapture(await readCapture('permit'))
  if (!result || result.error || result.exceededTransferLimit || !Array.isArray(result.features) ||
      result.features.length !== 1) return reject('INVALID_PERMIT_CAPTURE')
  const row = result.features[0]?.attributes
  if (typeof row?.Record_ID !== 'string' || typeof row.Parcel !== 'string') return reject('INVALID_PERMIT_ID')
  const captures = input.captures.captures.filter(c => c.name === 'permit')
  const request = captures[0]?.request
  const layer = row.Record_ID?.[0] === 'A' ? 'A_Permits/FeatureServer/7' : 'P_Permits/FeatureServer/6'
  const url = 'https://services6.arcgis.com/9zKHLCgIwu2HFA5O/arcgis/rest/services/New_Construction_' + layer + '/query'
  const where = "Record_ID = '" + row.Record_ID + "'"
  if (captures.length !== 1 || request?.method !== 'GET' || request.url !== url ||
      JSON.stringify(request.multiValueQueryString?.where) !== JSON.stringify([where]) ||
      !/^[AP]\d+-\d+$/.test(row.Record_ID) || (input.captures.request_identifier &&
      input.captures.request_identifier !== row.Record_ID) ||
      !/^\d{6}[A-Z0-9]{12}$/.test(row.Parcel) || /^0+$/.test(row.Parcel) ||
      !Number.isSafeInteger(row.File_Date) || row.File_Date <= 0 || row.File_Date > 8640000000000000) return reject('INVALID_PERMIT_EVIDENCE')
  const filed = new Date(row.File_Date).toISOString().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(filed)) return reject('INVALID_FILING_DATE')
  if (typeof row.Full_Address !== 'string') return reject('MISSING_PERMIT_SITE')
  const fields = row.Full_Address.trim().toUpperCase().split(/\s*,\s*/)
  const zip = /^FL\s+(\d{5}(?:-\d{4})?)$/.exec(fields?.pop())
  const city = fields?.pop()
  if (!zip || !city || !fields[0] || fields.length > 2 || (fields.length === 2 &&
      !/^(?:#|UNIT\b|APT\b|STE\b|SUITE\b|BLDG\b|LOT\b)/.test(fields[1]))) return reject('INVALID_PERMIT_SITE')
  const site = address({ SitusStreet: fields.join(' '), situsCity: city, situsZip: zip[1] })
  if (!site) return reject('INVALID_PERMIT_SITE')
  // Match_addr is geocoder output. Full_Address is the filed street and unit.
  await writeJson('source_http_request', request)
  await writeJson('parcel', { parcel_identifier: row.Parcel })
  await writeJson('normalized_address', site)
  const dwelling = row.Permit_For === 'Residential' && ['Single Family', 'Townhouse'].includes(row.SubType)
  await writeJson('property_improvement', {
    permit_number: row.Record_ID,
    application_received_date: filed,
    improvement_type: permitType(row),
    improvement_status: row.Record_Status === 'Issued' ? 'Permitted' : null,
    improvement_action: ['New', 'Addition', 'Alteration'].includes(row.SubType) ? row.SubType : null,
    is_disaster_recovery: row.Hurricane_Related === 'Yes' ? true : null,
    completion_date: null, contractor_type: null,
  })
  await writeRelationship({
    type: 'parcel_has_property_improvement', name: 'rel_permit', from: 'parcel', to: 'property_improvement',
  })
  await writeRelationship({
    type: 'property_improvement_has_address', name: 'rel_address', from: 'property_improvement', to: 'normalized_address',
  })
  for (const from of ['property_improvement', 'parcel', 'normalized_address']) {
    await writeRelationship({
      type: from + '_has_source_http_request', name: 'rel_source_' + from,
      from, to: 'source_http_request',
    })
  }
  if (/^https:\/\/aca-prod\.accela\.com\/osceola\/CAP\/CapDetail\.aspx\?/i.test(row.PermitCenterLink)) {
    await writeJson('file', {
      document_type: 'BuildingPermit', name: 'Permit record ' + row.Record_ID, original_url: row.PermitCenterLink,
    })
    await writeRelationship({
      type: 'property_improvement_has_file', name: 'rel_permit_file', from: 'property_improvement', to: 'file',
    })
    await writeRelationship({
      type: 'file_has_source_http_request', name: 'rel_source_file', from: 'file', to: 'source_http_request',
    })
  }
  if (dwelling) {
    const townhouse = row.SubType === 'Townhouse'
    await writeJson('property', {
      parcel_identifier: row.Parcel, property_legal_description_text: null,
      property_type: townhouse ? 'Townhouse' : 'SingleFamily', property_usage_type: 'Residential',
      // Townhouse counts can cover the entire block, not the individual parcel.
      ...(!townhouse && row.NumberofUnits === 1 ? { number_of_units: 1 } : {}),
    })
    await writeRelationship({
      type: 'property_has_property_improvement', name: 'rel_property', from: 'property', to: 'property_improvement',
    })
    await writeRelationship({
      type: 'property_has_source_http_request', name: 'rel_source_property', from: 'property', to: 'source_http_request',
    })
    const stories = Number(row.Stories)
    if (Number.isFinite(stories) && stories > 0) {
      await writeJson('structure', structure(stories))
      await writeRelationship({
        type: 'property_improvement_has_structure', name: 'rel_structure', from: 'property_improvement', to: 'structure',
      })
      await writeRelationship({
        type: 'structure_has_source_http_request', name: 'rel_source_structure', from: 'structure', to: 'source_http_request',
      })
    }
    // Filing data does not establish the required layout finish/interior flags.
  }
  if (input.capture_documents) {
    await writeRelationship({
      type: 'source_http_request_has_source_document', name: 'rel_document',
      from: 'source_http_request', to: input.capture_documents.permit,
    })
  }
}
