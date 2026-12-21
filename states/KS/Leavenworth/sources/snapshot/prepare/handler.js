// RealEstateDataset.com, U.S. Property Records, release 2026-12, CC BY-NC 4.0.
// https://realestatedataset.com/license — noncommercial use with attribution.
// The mirror has partial coverage. Never infer absence of sales from a miss.
const url = 'https://datasets-server.huggingface.co/filter';
const dataset = 'realestatedataset/us-property-records';
// Some snapshot APNs include the Kansas county prefix. Always use the exact input.
const valid = (id) => typeof id === 'string' && /^(?:052)?(?!0+$)\d{16}$/.test(id);
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'20103\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});

function validRecord(data, id) {
  const result = data?.rows?.[0],
    a = result?.row;
  const columns =
    'id street unit city state zip lat lng parcel_apn county_fips property_type beds baths sqft lot_sqft year_built heating_type central_air pool garage waterfront fireplace basement last_sold_price last_sold_date'.split(
      ' ',
    );
  return (
    !data?.error &&
    Array.isArray(data?.rows) &&
    data.rows.length === 1 &&
    data.num_rows_total === 1 &&
    Array.isArray(result?.truncated_cells) &&
    result.truncated_cells.length === 0 &&
    (data.dataset == null || data.dataset === dataset) &&
    (data.config == null || data.config === 'default') &&
    (data.split == null || data.split === 'train') &&
    Array.isArray(data.features) &&
    data.features.length === columns.length &&
    columns.every((k) => data.features.some((f) => f?.name === k) && Object.hasOwn(a ?? {}, k)) &&
    Object.keys(a).length === columns.length &&
    typeof a.id === 'string' &&
    /^stp_[A-Za-z0-9]+$/.test(a.id) &&
    a.parcel_apn === id &&
    a.county_fips === '20103' &&
    a.state === 'KS'
  );
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.parcel_id ?? input?.request_identifier;
  if (
    !valid(id) ||
    keys.length !== 1 ||
    keys.some((k) => !['parcel_id', 'request_identifier'].includes(k) || input[k] !== id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected one Leavenworth parcel identifier as a string');

  async function get(q) {
    const request = { url, method: 'GET', multiValueQueryString: q };
    const response = await tools.http.request(request);
    if (response.status !== 200) throw Error('Property dataset HTTP ' + response.status);
    return response;
  }
  const record = await get(query(id));
  if (!validRecord(record.json(), id)) throw Error('INVALID_PROPERTY_RECORD');
  await tools.capture.save('record', record);
}
