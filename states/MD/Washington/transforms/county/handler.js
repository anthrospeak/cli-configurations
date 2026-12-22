const url = 'https://opendata.maryland.gov/resource/ve5r-xd52.json'
const key = 'account_id_mdp_field_acctid'
const valid = (id) => typeof id === 'string' && /^22[0-9]{8}$/.test(id) && !/000000$/.test(id)
// MDP display address fields may contain mail. Select only SDAT premises.
const projection = [
  'jurisdiction_code_mdp_field_jurscode',
  'county_name_mdp_field_cntyname',
  'account_id_mdp_field_acctid',
  'mdp_longitude_mdp_field_digxcord_converted_to_wgs84',
  'mdp_latitude_mdp_field_digycord_converted_to_wgs84',
  'record_key_county_code_sdat_field_1',
  'record_key_district_ward_sdat_field_2',
  'record_key_account_number_sdat_field_3',
  'legal_description_line_1_mdp_field_legal1_sdat_field_17',
  'legal_description_line_2_mdp_field_legal2_sdat_field_18',
  'legal_description_line_3_mdp_field_legal3_sdat_field_19',
  'mdp_street_address_units_mdp_field_strtunt',
  'premise_address_number_mdp_field_premsnum_sdat_field_20',
  'premise_address_number_suffix_sdat_field_21',
  'premise_address_direction_mdp_field_premsdir_sdat_field_22',
  'premise_address_name_mdp_field_premsnam_sdat_field_23',
  'premise_address_type_mdp_field_premstyp_sdat_field_24',
  'premise_address_city_mdp_field_premcity_sdat_field_25',
  'premise_address_zip_code_mdp_field_premzip_sdat_field_26',
  'premise_address_zip_4_code_mdp_field_premzip2_sdat_field_27',
  'premise_address_condominium_unit_no_sdat_field_28',
  'deed_reference_1_liber_mdp_field_dr1liber_sdat_field_30',
  'deed_reference_1_folio_mdp_field_dr1folio_sdat_field_31',
  'section_mdp_field_section_sdat_field_39',
  'block_mdp_field_block_sdat_field_40',
  'lot_mdp_field_lot_sdat_field_41',
  'zoning_code_mdp_field_zoning_sdat_field_45',
  'mdp_street_address_type_code_mdp_field_resityp',
  'land_use_code_mdp_field_lu_desclu_sdat_field_50',
  'property_factors_utilities_water_mdp_field_pfuw_sdat_field_63',
  'property_factors_utilities_sewer_mdp_field_pfus_sdat_field_64',
  'sales_segment_1_transfer_date_yyyy_mm_dd_mdp_field_tradate_sdat_field_89',
  'sales_segment_2_transfer_date_yyyy_mm_dd_sdat_field_109',
  'sales_segment_3_transfer_date_yyyy_mm_dd_sdat_field_129',
  'prior_assessment_year_total_assessment_sdat_field_161',
  'current_cycle_data_land_value_mdp_field_names_nfmlndvl_curlndvl_and_sallndvl_sdat_field_164',
  'current_cycle_data_improvements_value_mdp_field_names_nfmimpvl_curimpvl_and_salimpvl_sdat_field_165',
  'current_cycle_data_date_assessed_yyyy_mm_mdp_field_lastassd_sdat_field_169',
  'current_assessment_year_total_assessment_sdat_field_172',
  'c_a_m_a_system_data_year_built_yyyy_mdp_field_yearblt_sdat_field_235',
  'c_a_m_a_system_data_number_of_dwelling_units_mdp_field_bldg_units_sdat_field_239',
  'c_a_m_a_system_data_number_of_stories_mdp_field_bldg_story_sdat_field_240',
  'c_a_m_a_system_data_land_area_mdp_field_landarea_sdat_field_242',
  'c_a_m_a_system_data_land_unit_of_measure_mdp_field_luom_sdat_field_243',
  'c_a_m_a_system_data_effective_width_mdp_field_width_sdat_field_244',
  'c_a_m_a_system_data_effective_depth_mdp_field_depth_sdat_field_245',
  'additional_c_a_m_a_data_dwelling_construction_code_mdp_field_strucnst_sdat_field_263',
  'additional_c_a_m_a_data_building_style_code_and_description_mdp_field_strustyl_descstyl_sdat_field_264',
  'record_deletion_date_yyyy_mm_dd_sdat_field_398',
  'assessment_cycle_year_sdat_field_399',
].join(',')
function matches(r, id) {
  return (
    valid(id) &&
    r?.[key] === id &&
    r.jurisdiction_code_mdp_field_jurscode === 'WASH' &&
    r.county_name_mdp_field_cntyname === 'Washington' &&
    r.record_key_county_code_sdat_field_1 === '22' &&
    r.record_key_district_ward_sdat_field_2 === id.slice(2, 4) &&
    r.record_key_account_number_sdat_field_3 === id.slice(4) &&
    r.record_deletion_date_yyyy_mm_dd_sdat_field_398 === '0000.00.00'
  )
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
const placeholders =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|NONE|NOT ASSIGNED|NULL|N\/A|NO ADDRESS|UNAVAILABLE|P\.? ?O\.? BOX|VACANT|TEMPORARY|PENDING|UNDETERMINED|TO BE DETERMINED|NO NAME|UNDEFINED|NA|UNK)\b/
const suffixes =
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'.split(
    ' ',
  )
const longTypes = {
  ROAD: 'RD',
  AVENUE: 'AVE',
  DRIVE: 'DR',
  CIRCLE: 'CIR',
  TERRACE: 'TER',
  LANE: 'LN',
  STREET: 'ST',
  BOULEVARD: 'BLVD',
  COURT: 'CT',
  HIGHWAY: 'HWY',
  PLACE: 'PL',
  PARKWAY: 'PKWY',
  SQUARE: 'SQ',
  TRAIL: 'TRL',
  CROSSING: 'XING',
}

function address(number, pre, street, type, post, unit, city, zip, plus) {
  const suffix = suffixes.find((s) => s.toUpperCase() === (longTypes[type] || type))
  if (
    !/^[1-9]\d*[A-Z]?(?:-\d+[A-Z]?)?$/.test(number) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNIT|APT|SUITE|STE|BLDG|LOT|BLOCK|AND|ADDRESS|UNADDRESSED|UNNAMED|NOT AVAILABLE|NOT APPLICABLE)\b/.test(
      street,
    ) ||
    street.split(' ').some((word) => direction.test(word)) ||
    placeholders.test([street, city, unit].join(' ')) ||
    (type && !suffix) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    (city && !/^[A-Z][A-Z '-]*$/.test(city)) ||
    (zip && !/^\d{5}$/.test(zip)) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (unit && (!/^[A-Z0-9]+(?:[-./ ][A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit)))
  )
    return null
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
    county_name: 'Washington',
    state_code: 'MD',
    country_code: 'US',
  }
}
function sameQuery(actual, expected) {
  return (
    actual &&
    Object.keys(actual).length === Object.keys(expected).length &&
    Object.entries(expected).every(
      ([key, value]) => JSON.stringify(actual[key]) === JSON.stringify(value),
    )
  )
}
const blank = (keys) => Object.fromEntries(keys.split(' ').map((k) => [k, null]))
const structureKeys = [
  'architectural_style_type attachment_type exterior_wall_material_primary',
  'exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type',
  'flooring_material_primary flooring_material_secondary subfloor_material flooring_condition',
  'interior_wall_structure_material interior_wall_surface_material_primary',
  'interior_wall_surface_material_secondary interior_wall_finish_primary',
  'interior_wall_finish_secondary interior_wall_condition roof_covering_material',
  'roof_underlayment_type roof_structure_material roof_design_type roof_condition',
  'roof_age_years gutters_material gutters_condition roof_material_type foundation_type',
  'foundation_material foundation_waterproofing foundation_condition',
  'ceiling_structure_material ceiling_surface_material ceiling_insulation_type',
  'ceiling_height_average ceiling_condition exterior_door_material interior_door_material',
  'window_frame_material window_glazing_type window_operation_type window_screen_material',
  'primary_framing_material secondary_framing_material structural_damage_indicators',
].join(' ')
const utilityKeys = [
  'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type',
  'plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity',
  'electrical_wiring_type hvac_condensing_unit_present',
  'electrical_wiring_type_other_description solar_panel_type',
  'solar_panel_type_other_description smart_home_features',
  'smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
].join(' ')
const lotKeys = [
  'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view',
  'fencing_type fence_height fence_length driveway_material driveway_condition',
  'lot_condition_issues',
].join(' ')

export async function handler({ input, readCapture, writeJson, writeRelationship, block, reject }) {
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_CAPTURE_FORMAT')
  const capture = archive.captures[0],
    request = capture?.request
  if (
    archive.captures.length !== 1 ||
    capture?.name !== 'assessment' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    !input.capture_documents?.assessment
  )
    return reject('INVALID_CAPTURE_PROVENANCE')
  const parameters = request.multiValueQueryString
  if (
    !parameters ||
    Object.values(parameters).some(
      (values) => !Array.isArray(values) || values.length !== 1 || typeof values[0] !== 'string',
    )
  )
    return reject('INVALID_QUERY')
  const source =
    url +
    '?' +
    Object.entries(parameters)
      .map(([key, values]) => encodeURIComponent(key) + '=' + encodeURIComponent(values[0]))
      .join('&')
  if (archive.sourceUrl !== source) return reject('SOURCE_URL_CONFLICT')
  const raw = await readCapture('assessment')
  let rows
  try {
    rows = JSON.parse(raw)
  } catch {
    return reject('MALFORMED_SOURCE_JSON')
  }
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0]) return reject('EXPECTED_ONE_RECORD')
  const row = rows[0]
  const id = parameters[key]?.[0]
  if (
    !matches(row, id) ||
    !sameQuery(parameters, { [key]: [id], $select: [projection] }) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (archive.parcel_id != null && archive.parcel_id !== id)
  )
    return reject('SDAT_ACCOUNT_CONFLICT')
  const f = {}
  const allowed = new Set(projection.split(','))
  for (const [name, value] of Object.entries(row)) {
    if (!allowed.has(name) || (value != null && typeof value !== 'string'))
      return reject('INVALID_SDAT_FIELD')
    const n = /_sdat_field_(\d+)$/.exec(name)?.[1]
    if (n) f[n] = (value ?? '').trim()
  }
  const [pre, street, type, city, zip, plus, unit] = [22, 23, 24, 25, 26, 27, 28].map((i) =>
    clean(f[i]),
  )
  const mdpUnit = clean(row.mdp_street_address_units_mdp_field_strtunt)
  const condo = row.mdp_street_address_type_code_mdp_field_resityp === 'CN'
  // SDAT condominium numbers alone do not establish a postal unit.
  if (mdpUnit !== unit || (condo && !unit)) return reject('AMBIGUOUS_UNIT')
  if (!/^\d+$/.test(f[20]) || !city || !zip || /^0+$/.test(zip)) return reject('INCOMPLETE_PREMISE')
  const site = address(
    f[20].replace(/^0+/, '') + clean(f[21]),
    pre,
    street,
    type,
    '',
    unit,
    city,
    zip,
    plus,
  )
  if (!site) return reject('INVALID_PREMISE')
  const location = {
    block: f[40] || null,
    lot: f[41] || null,
    section: f[39] || null,
    township: null,
    range: null,
  }
  const lat = row.mdp_latitude_mdp_field_digycord_converted_to_wgs84
  const lon = row.mdp_longitude_mdp_field_digxcord_converted_to_wgs84
  if (lat || lon) {
    if (!(Number(lat) > 38 && Number(lat) < 40 && Number(lon) > -79 && Number(lon) < -77))
      return reject('INVALID_COORDINATES')
    Object.assign(location, { latitude: Number(lat), longitude: Number(lon) })
  }
  if (!Object.values(location).some(Boolean)) return reject('MISSING_LOCATION')
  if (f[239] && !/^\d+$/.test(f[239])) return reject('INVALID_UNIT_COUNT')
  const use = /^(Residential|Town House|Commercial|Industrial|Agricultural)\b/.exec(f[50])?.[1]
  const townhouse = use === 'Town House' || /^STRY TH /.test(f[264])
  const built =
    /^[12]\d{3}$/.test(f[235]) && +f[235] <= new Date().getUTCFullYear() ? +f[235] : undefined

  // SDAT current and prior assessment years. These are not tax bills.
  const taxes = []
  if (!/^(19|20)\d{2}$/.test(f[399])) return reject('MISSING_ASSESSMENT_YEAR')
  if (
    f[169] &&
    f[169] !== '0000.00' &&
    (!/^(19|20)\d{2}\.(0[1-9]|1[0-2])$/.test(f[169]) || +f[169].slice(0, 4) > +f[399])
  )
    return reject('INVALID_ASSESSMENT_DATE')
  if ([161, 164, 165, 172].some((i) => f[i] && !/^\d+(?:\.\d+)?$/.test(f[i])))
    return reject('INVALID_ASSESSMENT_AMOUNT')
  for (const [field, offset] of [
    [172, 0],
    [161, 1],
  ]) {
    if (!Number(f[field])) continue
    const tax = {
      tax_year: Number(f[399]) - offset,
      property_assessed_value_amount: Number(f[field]),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    // Never project today's appraisal back onto the prior year.
    if (!offset && f[169] && f[169] !== '0000.00') {
      if (f[164]) tax.property_land_amount = Number(f[164])
      if (f[165]) tax.property_building_amount = Number(f[165])
    }
    taxes.push(tax)
  }

  // No allocation evidence for consideration. Preserve each distinguishable transfer date.
  const transfers = []
  for (const field of [89, 109, 129]) {
    const value = f[field]
    if (!value || value === '0000.00.00') continue
    const date = value.replaceAll('.', '-')
    if (
      !/^(18|19|20)\d\d-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      date === '1899-12-30' ||
      date > new Date().toISOString().slice(0, 10) ||
      (transfers.length && transfers[transfers.length - 1].date < date)
    )
      return reject('INVALID_OR_AMBIGUOUS_TRANSFER_DATES')
    // Same-day segments have identical publishable facts. Keep the first reference.
    if (!transfers.some((item) => item.date === date)) transfers.push({ date, field })
  }

  if ([240, 242, 244, 245].some((i) => f[i] && !/^\d+(?:\.\d+)?$/.test(f[i])))
    return reject('INVALID_STRUCTURE_OR_LOT_DIMENSIONS')
  if (f[243] === 'S' && +f[242] && !Number.isSafeInteger(+f[242])) return reject('INVALID_LOT_SIZE')
  const amount = (v) => Number(v) || null
  const stories = / (\d+)( 1\/2)? Story\b/.exec(f[264])
  const described = stories ? Number(stories[1]) + (stories[2] ? 0.5 : 0) : null
  if (described && +f[240] && +f[240] !== described) return reject('CONFLICTING_STORY_COUNTS')

  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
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
  await emit('normalized_address', site)

  await emit('property', {
    parcel_identifier: id,
    property_type: condo && unit ? 'Unit' : 'LandParcel',
    property_legal_description_text: [f[17], f[18], f[19]].filter(Boolean).join(' ') || null,
    zoning: f[45] || undefined,
    property_usage_type: use === 'Town House' ? 'Residential' : use,
    structure_form: townhouse ? 'TownhouseRowhouse' : undefined,
    number_of_units: +f[239] || undefined,
    property_structure_built_year: built,
    build_status: built || /^IMPS\b/.test(f[17]) ? 'Improved' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Washington SDAT assessment ' + id,
    original_url: input.captures.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const area = amount(f[242])
  const sqft = f[243] === 'S' ? area : null
  const acres = f[243] === 'A' ? area : null
  const width = amount(f[244])
  const depth = amount(f[245])
  if (sqft || acres || width || depth) {
    const lot = blank(lotKeys)
    lot.lot_width_feet = width || null
    lot.lot_length_feet = depth || null
    if (sqft || acres) {
      lot.lot_area_sqft = sqft
      if (acres) lot.lot_size_acre = acres
      lot.lot_type = (sqft ? sqft > 10890 : acres > 0.25)
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre'
    }
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const structure = blank(structureKeys)
  structure.number_of_stories = described || amount(f[240])
  if (/^Brick \(/.test(f[263])) structure.exterior_wall_material_primary = 'Brick'
  if (townhouse) structure.attachment_type = 'Attached'
  if (Object.values(structure).some(Boolean)) {
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  const utility = blank(utilityKeys)
  if (/^Public Sewer\b/.test(f[64])) utility.sewer_type = 'Public'
  if (/^Public Water\b/.test(f[63])) utility.water_source_type = 'Public'
  if (utility.water_source_type || utility.sewer_type) {
    await emit('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }

  for (const tax of taxes) {
    const name = 'tax_' + tax.tax_year
    await emit('tax', tax, name)
    await link('property_has_tax', 'property', name)
  }

  for (const transfer of transfers) {
    const name = 'sales_history_' + transfer.field
    await emit('sales_history', { ownership_transfer_date: transfer.date }, name)

    await link('property_has_sales_history', 'property', name)
    if (transfer.field === 89 && /^\d+$/.test(f[30]) && /^\d+$/.test(f[31]) && +f[30] && +f[31]) {
      await emit('deed', { book: f[30], page: f[31] })
      await link('sales_history_has_deed', name, 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
  }
}
