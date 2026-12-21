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

function parseCapture(text) {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject, skip }) {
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
  const source = requestFor('tax_history', 'PropertyValues')
  if (!source) return reject('INVALID_HISTORY_REQUEST')
  const result = parseCapture(await readCapture('tax_history'))
  const history = result?.value
  if (!Array.isArray(history) || result['@odata.nextLink'] ||
      history.some(r => typeof r?.strap !== 'string' || r.strap.trim() !== id)) {
    return reject('INVALID_HISTORY_CAPTURE')
  }
  if (new Set(history.map(r => r.tax_yr)).size !== history.length) return reject('DUPLICATE_TAX_YEAR')
  const taxes = history.map(mapRecord)
  if (taxes.some(tax => !tax)) return reject('INVALID_TAX_RECORD')
  const current = mapRecord({
    tax_yr: row.taxyear, tax_val: row.currTaxable, asd_val: row.currassessedvalue,
    jst_val: row.currJustValue, tot_bld_val: row.tot_bld_val, tot_lnd_val: row.tot_lnd_val,
  })
  if (!history.length && !current) {
    if (row.taxyear != null || row.currTaxable != null) return reject('INVALID_CURRENT_TAX')
    return skip('NO_TAX_RECORDS')
  }
  await writeJson('source_http_request', request)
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
  await writeJson('normalized_address', situs)
  await writeJson('location', {
    latitude: row.lat || null, longitude: row.lon || null, block: null,
    lot: /\bLOT\s+([A-Z0-9-]+)\s*$/i.exec(row.Legals || '')?.[1] || null,
    section: id.slice(0, 2), township: id.slice(2, 4), range: id.slice(4, 6),
  })
  await writeRelationship({ type: 'property_has_address', name: 'rel_address', from: 'property', to: 'normalized_address' })
  await writeRelationship({ type: 'property_has_location', name: 'rel_location', from: 'property', to: 'location' })
  for (const from of ['property', 'normalized_address', 'location']) {
    await writeRelationship({
      type: from + '_has_source_http_request', name: 'rel_source_' + from,
      from, to: 'source_http_request',
    })
  }
  if (input.capture_documents) {
    await writeRelationship({
      type: 'source_http_request_has_source_document', name: 'rel_document',
      from: 'source_http_request', to: input.capture_documents.parcel,
    })
  }

  await writeJson('source_http_request_history', source)
  if (input.capture_documents) {
    await writeRelationship({
      type: 'source_http_request_has_source_document', name: 'rel_document_history',
      from: 'source_http_request_history', to: input.capture_documents.tax_history,
    })
  }
  // When the current roll is the only tax evidence, link the parcel file, not an empty history.
  const fileSource = history.length ? source : request
  await writeJson('file', {
    name: history.length ? 'PropertyValues.json' : 'ParcelMarket.json',
    original_url: fileSource.url + '?%24filter=' + encodeURIComponent(filter).replace(/'/g, '%27'),
  })
  await writeRelationship({ type: 'property_has_file', name: 'rel_file', from: 'property', to: 'file' })
  await writeRelationship({
    type: 'file_has_source_http_request', name: 'rel_file_source', from: 'file',
    to: history.length ? 'source_http_request_history' : 'source_http_request',
  })
  // The working roll can already have advanced past the last certified year.
  // Give it the parcel request as provenance and never replace a history row.
  if (current && !history.some(record => record.tax_yr === row.taxyear)) {
    await writeJson('tax_current', current)
    if (!history.length) {
      await writeRelationship({ type: 'tax_has_file', name: 'rel_file_current', from: 'tax_current', to: 'file' })
    }
    await writeRelationship({ type: 'property_has_tax', name: 'rel_tax_current', from: 'property', to: 'tax_current' })
    await writeRelationship({
      type: 'tax_has_source_http_request', name: 'rel_source_current', from: 'tax_current', to: 'source_http_request',
    })
  }
  for (const [index, tax] of taxes.entries()) {
    const name = 'tax_' + (index + 1)
    await writeJson(name, tax)
    await writeRelationship({ type: 'property_has_tax', name: 'rel_' + name, from: 'property', to: name })
    await writeRelationship({ type: 'tax_has_file', name: 'rel_file_' + name, from: name, to: 'file' })
    await writeRelationship({
      type: 'tax_has_source_http_request', name: 'rel_source_' + name,
      from: name, to: 'source_http_request_history',
    })
  }
}

function mapRecord(record) {
  if (!Number.isInteger(record.tax_yr) || record.tax_yr < 1901 || record.tax_yr > 9999 ||
      !Number.isFinite(record.tax_val) || record.tax_val < 0) {
    return null
  }
  // The PropertyValues endpoint reports valuations, not the bill or payments.
  const tax = {
    tax_year: record.tax_yr,
    property_taxable_value_amount: record.tax_val,
    property_building_amount: record.tot_bld_val ?? null,
    property_land_amount: record.tot_lnd_val ?? null,
    property_exemption_amount: record.ex_val ?? null,
    monthly_tax_amount: null, period_start_date: null, period_end_date: null,
  }
  if (Number.isFinite(record.asd_val)) tax.property_assessed_value_amount = record.asd_val
  if (Number.isFinite(record.jst_val)) tax.property_market_value_amount = record.jst_val
  return tax
}
