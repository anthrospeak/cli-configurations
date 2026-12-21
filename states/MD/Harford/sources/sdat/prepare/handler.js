const url = 'https://opendata.maryland.gov/resource/ygxu-5v84.json'
const key = 'account_id_mdp_field_acctid'

// SDAT premise only. The MDP composite street, city and ZIP can use owner mail.
// Deed-wide consideration cannot establish the amount allocated to this account.
const select = [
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

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    typeof id !== 'string' ||
    !/^13[0-9]{8}$/.test(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only the Harford SDAT account string')
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: { [key]: [id], $select: [select] },
  })
  if (reply.status !== 200) throw Error('SDAT request failed')
  const rows = reply.json()
  const r = rows?.[0]
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    r?.account !== id ||
    r.jurisdiction !== 'HARF' ||
    r.county !== 'Harford' ||
    r.county_code !== '13' ||
    r.district !== id.slice(2, 4) ||
    r.account_no !== id.slice(4) ||
    r.deleted !== '0000.00.00'
  )
    throw Error('Expected one active matching Harford account')
  await tools.capture.save('assessment', reply)
}
