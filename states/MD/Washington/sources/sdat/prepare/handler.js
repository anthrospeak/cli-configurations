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

export async function fetch({ input, params, tools }) {
  if (!input || Object.keys(params ?? {}).length || Object.keys(input).length !== 1)
    throw Error('Provide one Washington County SDAT account')
  const id = input.parcel_id ?? input.request_identifier
  if (!valid(id)) throw Error('Expected a ten-digit Washington County account string')
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: { [key]: [id], $select: [projection] },
  })
  if (response.status !== 200) throw Error('SDAT request failed: ' + response.status)
  const rows = response.json()
  if (!Array.isArray(rows) || rows.length !== 1 || !matches(rows[0], id))
    throw Error('Missing, deleted, duplicate or conflicting SDAT account')
  const allowed = new Set(projection.split(','))
  if (Object.keys(rows[0]).some((field) => !allowed.has(field)))
    throw Error('Unexpected SDAT columns')
  await tools.capture.save('assessment', response)
}
