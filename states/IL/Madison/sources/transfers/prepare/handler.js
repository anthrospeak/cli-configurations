const validPin = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d-\d{2}-\d{2}-\d{2}-\d{3}-\d{3}(?:\.\d{3})?$/.test(id);
// Illinois Department of Revenue, MyDec PTAX-203. Select property and deed
// facts only. Line 1 Unit is the lot measurement unit, not an apartment.
const capture = 'transfers';
const url = 'https://data.illinois.gov/resource/pcfi-rsxu.json';
const fields = [
  'declaration_id',
  'status',
  'document_number',
  'date_recorded',
  'full_address',
  'line_1_street',
  'line_1_city',
  'line_1_zip_code',
  'line_1_county',
  'line_1_primary_pin',
  'line_1_split_parcel',
  'line_2_total_parcels',
  'line_3_additional_pins',
  'line_4_instrument_date',
  'line_5_instrument_type',
  'line_10c_transfer_of_100',
  'line_10g_short_sale',
  'line_10h_bank_reo',
  'line_10j_seller_buyer_is',
  'line_11_full_consideration',
  'line_12a_total_personal',
  'line_12b_mobile_home_included',
  'line_13_net_consideration',
  'line_14_amount_of_other',
];
const query = (id) => ({
  $select: [fields.join(',')],
  line_1_county: ['Madison'],
  line_1_primary_pin: [id],
  $order: ['line_4_instrument_date DESC,date_recorded DESC,declaration_id DESC'],
  $limit: ['101'],
});
function validResponse(data, id) {
  return (
    Array.isArray(data) &&
    data.length < 101 &&
    data.every(
      (r) =>
        r?.line_1_primary_pin === id &&
        r.line_1_county === 'Madison' &&
        Object.keys(r).every((k) => fields.includes(k)),
    )
  );
}
export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !validPin(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200 || !validResponse(response.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save(capture, response);
}
