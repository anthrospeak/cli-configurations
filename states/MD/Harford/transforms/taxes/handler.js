const url = 'https://opendata.maryland.gov/resource/ygxu-5v84.json'
const key = 'account_id_mdp_field_acctid'
const projection = [
  'jurisdiction_code_mdp_field_jurscode as jurisdiction',
  'county_name_mdp_field_cntyname as county',
  'account_id_mdp_field_acctid as account',
  'mdp_longitude_mdp_field_digxcord_converted_to_wgs84 as longitude',
  'mdp_latitude_mdp_field_digycord_converted_to_wgs84 as latitude',
  'mdp_street_address_type_code_mdp_field_resityp as resityp',
  'mdp_street_address_units_mdp_field_strtunt as mdp_unit',
  'record_key_county_code_sdat_field_1 as county_code',
  'record_key_district_ward_sdat_field_2 as district',
  'record_key_account_number_sdat_field_3 as account_no',
  'legal_description_line_1_mdp_field_legal1_sdat_field_17 as legal1',
  'legal_description_line_2_mdp_field_legal2_sdat_field_18 as legal2',
  'legal_description_line_3_mdp_field_legal3_sdat_field_19 as legal3',
  'premise_address_number_mdp_field_premsnum_sdat_field_20 as house',
  'premise_address_number_suffix_sdat_field_21 as letter',
  'premise_address_direction_mdp_field_premsdir_sdat_field_22 as direction',
  'premise_address_name_mdp_field_premsnam_sdat_field_23 as street',
  'premise_address_type_mdp_field_premstyp_sdat_field_24 as suffix',
  'premise_address_city_mdp_field_premcity_sdat_field_25 as city',
  'premise_address_zip_code_mdp_field_premzip_sdat_field_26 as zip',
  'premise_address_zip_4_code_mdp_field_premzip2_sdat_field_27 as plus_four',
  'premise_address_condominium_unit_no_sdat_field_28 as unit',
  'deed_reference_1_liber_mdp_field_dr1liber_sdat_field_30 as liber',
  'deed_reference_1_folio_mdp_field_dr1folio_sdat_field_31 as folio',
  'subdivision_code_mdp_field_subdivsn_sdat_field_37 as subdivision',
  'section_mdp_field_section_sdat_field_39 as section',
  'block_mdp_field_block_sdat_field_40 as block',
  'lot_mdp_field_lot_sdat_field_41 as lot',
  'zoning_code_mdp_field_zoning_sdat_field_45 as zoning',
  'land_use_code_mdp_field_lu_desclu_sdat_field_50 as land_use',
  'property_factors_utilities_water_mdp_field_pfuw_sdat_field_63 as water',
  'property_factors_utilities_sewer_mdp_field_pfus_sdat_field_64 as sewer',
  'sales_segment_1_transfer_date_yyyy_mm_dd_mdp_field_tradate_sdat_field_89 as transfer1',
  'sales_segment_2_transfer_date_yyyy_mm_dd_sdat_field_109 as transfer2',
  'sales_segment_3_transfer_date_yyyy_mm_dd_sdat_field_129 as transfer3',
  'prior_assessment_year_total_assessment_sdat_field_161 as previous',
  'current_cycle_data_land_value_mdp_field_names_nfmlndvl_curlndvl_and_sallndvl_sdat_field_164 as land',
  'current_cycle_data_improvements_value_mdp_field_names_nfmimpvl_curimpvl_and_salimpvl_sdat_field_165 as improvements',
  'current_cycle_data_date_assessed_yyyy_mm_mdp_field_lastassd_sdat_field_169 as assessed',
  'current_assessment_year_total_assessment_sdat_field_172 as current',
  'c_a_m_a_system_data_year_built_yyyy_mdp_field_yearblt_sdat_field_235 as built',
  'c_a_m_a_system_data_number_of_dwelling_units_mdp_field_bldg_units_sdat_field_239 as dwellings',
  'c_a_m_a_system_data_number_of_stories_mdp_field_bldg_story_sdat_field_240 as stories',
  'c_a_m_a_system_data_land_area_mdp_field_landarea_sdat_field_242 as area',
  'c_a_m_a_system_data_land_unit_of_measure_mdp_field_luom_sdat_field_243 as measure',
  'c_a_m_a_system_data_effective_width_mdp_field_width_sdat_field_244 as width',
  'c_a_m_a_system_data_effective_depth_mdp_field_depth_sdat_field_245 as depth',
  'additional_c_a_m_a_data_dwelling_construction_code_mdp_field_strucnst_sdat_field_263 as construction',
  'additional_c_a_m_a_data_building_style_code_and_description_mdp_field_strustyl_descstyl_sdat_field_264 as style',
  'record_deletion_date_yyyy_mm_dd_sdat_field_398 as deleted',
  'assessment_cycle_year_sdat_field_399 as cycle',
].join(',')

const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '')
const suffixes =
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'.split(
    ' ',
  )
function site(number, pre, street, type, post, unit, city, zip, plus) {
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const missing =
    /\b(?:UNKNOWN|NULL|NONE|UNASSIGNED|UNNAMED|TBD|N\/A|NA|UNK|VACANT|PENDING|NO ADDRESS|NO STREET|NOT ASSIGNED|UNAVAILABLE|P\.? ?O\.? BOX)\b/
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNIT|APT|SUITE|STE)\b/.test(street) ||
    street.split(' ').some((t) => direction.test(t)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    (type && !suffix) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    !/^21\d{3}$/.test(zip) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (unit && (!/^[A-Z0-9]+(?:[-. /][A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit))) ||
    missing.test([street, city, unit].join(' '))
  )
    return null
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
    county_name: 'Harford',
    state_code: 'MD',
    country_code: 'US',
  }
}
export async function handler({
  input,
  map,
  readCapture,
  writeJson,
  writeRelationship,
  skip,
  reject,
  block,
  retry,
}) {
  const caps = input.captures?.captures
  if (!Array.isArray(caps)) return block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!input.capture_documents?.assessment) return block('EMBED_CAPTURE_REQUIRED')
  const request = caps[0]?.request
  const q = request?.multiValueQueryString
  const id = q?.[key]?.[0]
  if (
    caps.length !== 1 ||
    caps[0]?.name !== 'assessment' ||
    request?.method !== 'GET' ||
    request.url !== url ||
    !Array.isArray(q?.[key]) ||
    q[key].length !== 1 ||
    typeof id !== 'string' ||
    !/^13\d{8}$/.test(id) ||
    Object.keys(q).length !== 2 ||
    !Array.isArray(q.$select) ||
    q.$select.length !== 1 ||
    typeof q.$select[0] !== 'string' ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id) ||
    !input.captures.sourceUrl?.startsWith(url + '?' + key + '=' + id + '&') ||
    q.$select[0] !== projection
  )
    return reject('INVALID_ASSESSMENT_REQUEST')
  const raw = await readCapture('assessment')
  let rows
  try {
    rows = JSON.parse(raw)
  } catch {
    return reject('INVALID_ASSESSMENT_JSON')
  }
  if ([429, 502, 503, 504].includes(rows?.status)) return retry('TEMPORARY_SDAT_FAILURE')
  const r = rows?.[0]
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    r?.account !== id ||
    r.county !== 'Harford' ||
    r.jurisdiction !== 'HARF' ||
    r.county_code !== '13' ||
    r.district !== id.slice(2, 4) ||
    r.account_no !== id.slice(4) ||
    r.deleted !== '0000.00.00'
  )
    return reject('ACCOUNT_CONFLICT')
  const selected = new Set(projection.split(',').map((field) => field.split(' as ')[1]))
  if (
    Object.keys(r).some((k) => !selected.has(k)) ||
    Object.values(r).some((v) => v != null && typeof v !== 'string')
  )
    return reject('INVALID_ASSESSMENT_FIELD')
  const unit = clean(r.unit)
  if ((clean(r.mdp_unit) && clean(r.mdp_unit) !== unit) || (!unit && r.resityp === 'CN'))
    return reject('AMBIGUOUS_UNIT')
  const address = site(
    clean(r.house).replace(/^0+/, '') + clean(r.letter),
    clean(r.direction),
    clean(r.street),
    clean(r.suffix),
    '',
    unit,
    clean(r.city),
    clean(r.zip),
    clean(r.plus_four),
  )
  if (!address || !/^\d+$/.test(r.house) || (r.letter && !/^[A-Z]$/.test(clean(r.letter))))
    return reject('INVALID_PREMISE')
  const location = {
    township: null,
    range: null,
    section: r.section || null,
    block: r.block || null,
    lot: r.lot || null,
  }
  if (r.longitude || r.latitude) {
    if (!(+r.latitude > 39 && +r.latitude < 40 && +r.longitude > -77 && +r.longitude < -75))
      return reject('INVALID_COORDINATES')
    Object.assign(location, { latitude: +r.latitude, longitude: +r.longitude })
  }
  if (!Object.values(location).some(Boolean)) return reject('MISSING_LOCATION')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text:
      [r.legal1, r.legal2, r.legal3].filter(Boolean).join(' ') || null,
  }
  // SDAT labels assessment years, with current cycle values separate from phased assessments.
  const taxes = []
  if (r.current || r.previous) {
    if (
      !/^(19|20)\d\d$/.test(r.cycle) ||
      [r.current, r.previous, r.land, r.improvements].some((v) => v && !/^\d{1,12}$/.test(v))
    )
      return reject('INVALID_ASSESSMENT')
    for (const [offset, value] of [r.current, r.previous].entries()) {
      if (!(+value > 0)) continue
      const year = +r.cycle - offset
      const tax = {
        tax_year: year,
        property_assessed_value_amount: +value,
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      }
      if (
        !offset &&
        /^\d{4}\.(0[1-9]|1[0-2])$/.test(r.assessed) &&
        +r.assessed.slice(0, 4) <= year
      ) {
        if (r.land) tax.property_land_amount = +r.land
        if (r.improvements) tax.property_building_amount = +r.improvements
      }
      taxes.push(tax)
    }
  }
  if (!taxes.length) return skip('NO_ASSESSMENTS')

  // Only label source fields that contributed to the emitted entity.
  function trace(entity, value, fields) {
    for (const [field, keys] of Object.entries(fields)) {
      if (value[field] == null) continue
      for (const k of keys.split(' ')) if (r[k]) map('assessment', [0, k], { entity, field })
    }
  }
  trace('property', property, {
    parcel_identifier: 'account',
    property_legal_description_text: 'legal1 legal2 legal3',
  })
  trace('normalized_address', address, {
    street_number: 'house letter',
    street_name: 'street',
    street_pre_directional_text: 'direction',
    street_suffix_type: 'suffix',
    unit_identifier: 'unit',
    city_name: 'city',
    postal_code: 'zip',
    plus_four_postal_code: 'plus_four',
    county_name: 'county',
  })
  trace('location', location, {
    latitude: 'latitude',
    longitude: 'longitude',
    block: 'block',
    section: 'section',
    lot: 'lot',
  })
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.assessment,
  )
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('file', { name: 'Harford SDAT account ' + id, original_url: input.captures.sourceUrl })
  await link('property_has_file', 'property', 'file')

  for (const tax of taxes) {
    const name = 'tax_' + tax.tax_year
    trace(name, tax, {
      tax_year: 'cycle',
      property_assessed_value_amount: tax.tax_year === +r.cycle ? 'current' : 'previous',
      property_land_amount: 'land',
      property_building_amount: 'improvements',
    })
    await emit('tax', tax, name)
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
  }
}
