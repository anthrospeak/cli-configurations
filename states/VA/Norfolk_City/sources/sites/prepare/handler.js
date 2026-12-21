const name = 'sites'
const views = { sites: 'ere7-kake' }
// Norfolk Open Data. The FY20 and FY27 columns are numeric in Socrata.
// Keep the exact string in the request. Never coerce the account to a number.
const valid = (id) => typeof id === 'string' && /^\d{8}$/.test(id) && id !== '00000000'
function projection(n) {
  if (n === 'sites')
    return 'tax_account_number,gpin,full_address,address_status,house_number,predirectional,pretype,street_name,street_type,suffix_direction,parcel_centroid_latitude,parcel_centroid_longitude'
  const history =
    'parcel_id,lrsn,gpin,extension,effective_year,current_land_value,current_improvement_value,current_total_value,transfer_date,document_number'
  return n === 'fy27'
    ? history +
        ',legal_description,property_street_number,property_street_number_suffix,property_street_direction,property_street_name,property_street_type,property_street_suffix,unit_number,property_city,property_zip,acreage,land_square_footage,property_class_description,property_use,residential_finished_living,commercial_building_area,improvement_year_built'
    : history
}
const accountField = (n) => (n === 'sites' ? 'tax_account_number' : 'parcel_id')
function request(n, id) {
  return {
    method: 'GET',
    url: 'https://data.norfolk.gov/resource/' + views[n] + '.json',
    multiValueQueryString: { [accountField(n)]: [id], $select: [projection(n)], $limit: ['100'] },
  }
}
function validRows(n, id, rows) {
  if (
    !valid(id) ||
    !Array.isArray(rows) ||
    rows.length >= 100 ||
    (n === 'sites' && rows.length !== 1) ||
    (n === 'fy27' && !rows.length)
  )
    return false
  const expected = ['fy20', 'fy27'].includes(n) ? id.replace(/^0+/, '') : id
  const fields = projection(n).split(',')
  return rows.every(
    (r) =>
      r?.[accountField(n)] === expected &&
      Object.entries(r).every(([k, v]) => fields.includes(k) && typeof v === 'string') &&
      /^\d+$/.test(r.gpin || '') &&
      (n === 'sites' || /^\d+$/.test(r.lrsn || '')),
  )
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]]
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_NORFOLK_ACCOUNT')
  const response = await tools.http.request(request(name, id))
  if (response.status !== 200) throw Error('NORFOLK_OPEN_DATA_HTTP_ERROR')
  if (!validRows(name, id, response.json())) throw Error('INVALID_NORFOLK_ROWS')
  await tools.capture.save(name, response)
}
