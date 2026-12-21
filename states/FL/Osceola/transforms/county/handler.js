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

function propertyType(row) {
  const use = (row.dorDesc || '').toUpperCase()
  if (/VACANT/.test(use)) return 'VacantLand'
  if (/TIME[ -]?SHARE/.test(use)) return 'Timeshare'
  if (/CONDOMINIUM/.test(use)) return 'Condominium'
  if (/TOWN[ -]?(HOUSE|HOME)/.test(use)) return 'Townhouse'
  if (/SINGLE[ -]FAMILY/.test(use)) return 'SingleFamily'
  if (/MOBILE HOME/.test(use) && !/PARK/.test(use)) return 'MobileHome'
  if (/DUPLEX/.test(use)) return 'Duplex'
  if (Number.isInteger(row.numofbuildings) && row.numofbuildings >= 0) {
    return row.numofbuildings > 0 ? 'Building' : 'LandParcel'
  }
  return null
}

// The appraiser and Clerk index surname first. Avoid splitting unmarked
// compound surnames, trusts, or joint names into speculative individuals.
function indexedParty(value) {
  const name = value.trim().replace(/\s+/g, ' ')
  if (/\b(?:LLC|INC|CORPORATION|CORP|LTD|LLP|LP|BANK|ASSOCIATION)\.?$/i.test(name)) {
    return ['company', { name, sunbiz_document_number: null }]
  }
  if (/\b(?:TRUST|TRUSTEE|ESTATE|ET AL|AND|COMPANY|PARTNERS|HOLDINGS|INVESTMENTS)\b/i.test(name)) return null
  const parts = name.toUpperCase().split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts.at(-1)]
  if (suffix) parts.pop()
  if (parts.length < 2 || parts.length > 3 || !parts.every(p => /^[A-Z]+$/.test(p))) return null
  const [last, first, middle] = parts.map(p => p[0] + p.slice(1).toLowerCase())
  return ['person', {
    first_name: first, last_name: last, middle_name: middle || null, suffix_name: suffix || null,
    prefix_name: null, birth_date: null, veteran_status: null, us_citizenship_status: null,
  }]
}

function validDate(value) {
  const date = value?.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(value)) &&
    new Date(date).toISOString().slice(0, 10) === date && date !== '1900-01-01'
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
  const parcel = parseCapture(await readCapture('parcel'))
  if (!parcel || parcel['@odata.nextLink'] || !Array.isArray(parcel.value) || parcel.value.length !== 1) {
    return reject('INVALID_PARCEL_CAPTURE')
  }
  const [row] = parcel.value
  if (typeof row?.strap !== 'string' || (row.dsp_strap != null && typeof row.dsp_strap !== 'string')) {
    return reject('INVALID_PARCEL_IDENTIFIER')
  }
  const id = row.strap.trim()
  if (!/^\d{6}[A-Z0-9]{12}$/.test(id) || /^0+$/.test(id) ||
      (row.dsp_strap && row.dsp_strap.trim().replace(/-/g, '') !== id) ||
      (input.captures.request_identifier && input.captures.request_identifier.toUpperCase().trim().replace(/-/g, '') !== id)) {
    return reject('PARCEL_IDENTIFIER_MISMATCH')
  }
  const filter = "strap eq '" + id + "'"
  function requestFor(name, endpoint) {
    const matches = input.captures.captures.filter(c => c.name === name)
    const req = matches[0]?.request
    if (matches.length !== 1 || req?.method !== 'GET' ||
        req.url !== 'https://search.property-appraiser.org/api/v1/' + endpoint ||
        JSON.stringify(req.multiValueQueryString) !== JSON.stringify({ $filter: [filter] })) {
      return null
    }
    return req
  }
  const request = requestFor('parcel', 'ParcelMarket')
  if (!request) return reject('INVALID_PARCEL_REQUEST')
  if ([row.Legals, row.subName, row.Situs, row.dorDesc].some(v => v != null && typeof v !== 'string')) {
    return reject('INVALID_PARCEL_FIELDS')
  }
  const situs = address(row)
  if (!situs) return reject('INVALID_SITUS')
  const clean = value => value.trim().toUpperCase().replace(/\s+/g, ' ')
  if (row.Situs && clean(row.Situs) !== clean([row.SitusStreet, row.situsCity, 'FL', row.situsZip].join(' '))) {
    return reject('CONFLICTING_SITUS')
  }
  const type = propertyType(row)
  if (!type) return reject('UNSUPPORTED_PROPERTY_CLASSIFICATION')
  if (row.Owners != null && typeof row.Owners !== 'string') return reject('INVALID_OWNER_LIST')
  await writeJson('source_http_request', request)
  await writeJson('parcel', { parcel_identifier: id })
  await writeJson('property', {
    parcel_identifier: id,
    property_type: type,
    ...(type === 'VacantLand' && row.numofbuildings === 0 ? { build_status: 'VacantLand' } : {}),
    property_legal_description_text: row.Legals?.trim() || null,
    subdivision: row.subName?.trim() || null,
    property_structure_built_year: row.ayb || null,
    property_effective_built_year: row.eyb || null,
    number_of_units: Number.isInteger(row.livunits) ? row.livunits : null,
  })
  await writeRelationship({ type: 'property_has_parcel', name: 'rel_parcel', from: 'property', to: 'parcel' })
  await writeJson('normalized_address', situs)
  await writeJson('location', {
    latitude: row.lat || null, longitude: row.lon || null, block: null,
    lot: /\bLOT\s+([A-Z0-9-]+)\s*$/i.exec(row.Legals || '')?.[1] || null,
    section: id.slice(0, 2), township: id.slice(2, 4), range: id.slice(4, 6),
  })
  await writeRelationship({ type: 'property_has_address', name: 'rel_address', from: 'property', to: 'normalized_address' })
  await writeRelationship({ type: 'property_has_location', name: 'rel_location', from: 'property', to: 'location' })
  for (const from of ['property', 'parcel', 'normalized_address', 'location']) {
    await writeRelationship({
      type: from + '_has_source_http_request', name: 'rel_source_' + from,
      from, to: 'source_http_request',
    })
  }
  async function attach(name, data, type = name) {
    await writeJson(name, data)
    await writeRelationship({ type: 'property_has_' + type, name: 'rel_' + name, from: 'property', to: name })
    await writeRelationship({
      type: type + '_has_source_http_request', name: 'rel_source_' + name, from: name, to: 'source_http_request',
    })
  }
  if (Number.isFinite(row.totalAcres) && row.totalAcres > 0) {
    await attach('lot', {
      lot_size_acre: row.totalAcres,
      lot_type: row.totalAcres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: null, lot_length_feet: null, lot_width_feet: null, landscaping_features: null,
      view: null, fencing_type: null, fence_height: null, fence_length: null, driveway_material: null,
      driveway_condition: null, lot_condition_issues: null,
    })
  }
  if (Number.isInteger(row.numofbuildings) && row.numofbuildings >= 0) {
    await attach('structure', {
      number_of_buildings: row.numofbuildings,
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
  }
  // ParcelMarket's current roll can be newer than the certified PropertyValues history.
  if (Number.isInteger(row.taxyear) && row.taxyear >= 1901 && row.taxyear <= 9999 &&
      Number.isFinite(row.currTaxable) && row.currTaxable >= 0) {
    await attach('tax', {
      tax_year: row.taxyear, property_taxable_value_amount: row.currTaxable,
      property_building_amount: row.tot_bld_val ?? null, property_land_amount: row.tot_lnd_val ?? null,
      ...(Number.isFinite(row.currassessedvalue) ? { property_assessed_value_amount: row.currassessedvalue } : {}),
      ...(Number.isFinite(row.currJustValue) ? { property_market_value_amount: row.currJustValue } : {}),
      monthly_tax_amount: null, period_start_date: null, period_end_date: null,
    })
  }
  if (Number.isInteger(row.taxyear) && row.taxyear > 1901 && row.taxyear <= 9999 &&
      [row.prevAssessed, row.prevJust, row.prevTaxable].every(v => Number.isFinite(v) && v >= 0)) {
    await attach('tax_previous', {
      tax_year: row.taxyear - 1, property_taxable_value_amount: row.prevTaxable,
      property_assessed_value_amount: row.prevAssessed, property_market_value_amount: row.prevJust,
      property_building_amount: null, monthly_tax_amount: null, period_start_date: null, period_end_date: null,
    }, 'tax')
  }
  const date = typeof row.dos === 'string' && row.dos.slice(0, 10)
  if (date && validDate(row.dos) && Number.isFinite(row.price) && row.price >= 0) {
    await attach('sales_history', { ownership_transfer_date: date, purchase_price_amount: row.price })
  }
  const owners = [...new Set((row.Owners || '').split(';').map(name => name.trim()))].map(indexedParty).filter(Boolean)
  let mailing = null
  if (owners.length && row.MailAddr_1 && !row.MailAddr_2 && !row.MailAddr_3 && row.mailState === 'FL') {
    const mail = address({ SitusStreet: row.MailAddr_1, situsCity: row.mailCity, situsZip: row.mailZip })
    if (mail) {
      if (JSON.stringify(mail) === JSON.stringify(situs)) mailing = 'normalized_address'
      else {
        // A mailing address can be outside Osceola even when the situs is local.
        delete mail.county_name
        mailing = 'normalized_address_mail'
        await writeJson(mailing, mail)
        await writeRelationship({
          type: 'normalized_address_has_source_http_request', name: 'rel_source_mail', from: mailing, to: 'source_http_request',
        })
      }
    }
  }
  for (const [index, [type, data]] of owners.entries()) {
    const from = type + '_' + (index + 1)
    await writeJson(from, data)
    await writeRelationship({ type: type + '_has_property', name: 'rel_' + from, from, to: 'property' })
    await writeRelationship({
      type: type + '_has_source_http_request', name: 'rel_source_' + from, from, to: 'source_http_request',
    })
    if (mailing) await writeRelationship({ type: type + '_has_mailing_address', name: 'rel_mail_' + from, from, to: mailing })
  }
  if (input.capture_documents) {
    await writeRelationship({
      type: 'source_http_request_has_source_document', name: 'rel_document',
      from: 'source_http_request', to: input.capture_documents.parcel,
    })
  }
}
