// City of Reading, Property Taxes. Request every year for one Berks UPI.
// The portal stores Prop ID as a decimal. Keep the original string in the
// request, then verify the decimal spelling and district independently.
const facts = [
  'prop_id,tax_district,tax_unit,tax_unit_name,tax_year',
  'prop_des,prop_des_suffix,prop_des_dir,prop_des_st,to_address,condo_unit',
  'total_acreage,living_units,land_assess,bldg_assess,total_prop_assess',
  'market_value,lot_first,lot_last,grid_coord_n,grid_coord_w',
]
  .join(',')
  .split(',');
// The server groups on the original keys but returns only counts. Two
// groups in one year represent competing evidence even if the facts match.
const fields = [...facts, 'copies', 'billed', 'accounted'];
const valid = (id) =>
  typeof id === 'string' && /^(0[1-9]|1[0-9])\d{12}(?:\d{3})?$/.test(id);
function query(id) {
  return {
    method: 'GET',
    url: 'https://data.readingpa.gov/resource/t8ya-wnzc.json',
    multiValueQueryString: {
      prop_id: [id],
      $select: [
        facts.join(',') +
          ',count(prop_id) as copies,count(bill) as billed,count(acct_number) as accounted',
      ],
      $group: [facts.join(',') + ',bill,acct_number'],
      $order: ['tax_year'],
      $limit: ['101'],
    },
  };
}
function sameParcel(row, id) {
  return (
    row?.prop_id === id.replace(/^0/, '') &&
    row.tax_district === id.slice(0, 2).replace(/^0/, '') &&
    row.grid_coord_n === id.slice(2, 6) + '-' + id.slice(6, 8) &&
    row.grid_coord_w === id.slice(8, 10) + '-' + id.slice(10, 14) &&
    row.tax_unit === '1' &&
    row.tax_unit_name === 'READING & BERKS COUNTY' &&
    Object.entries(row).every(
      ([k, v]) => fields.includes(k) && typeof v === 'string',
    )
  );
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    !valid(id) ||
    Object.keys(input).length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(Object.keys(input)[0]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('EXPECTED_READING_UPI');
  const response = await tools.http.request(query(id));
  if (response.status !== 200) throw Error('READING_HTTP_' + response.status);
  const rows = response.json();
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length >= 101 ||
    !rows.every((row) => sameParcel(row, id))
  )
    throw Error('MISSING_TRUNCATED_OR_CONFLICTING_ROLL');
  await tools.capture.save('roll', response);
}
