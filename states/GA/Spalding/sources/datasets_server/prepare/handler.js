const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, CC BY-NC 4.0. See https://realestatedataset.com/license
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)\d{3}[A-Z ]?\d{5}(?:[A-Z]{1,2}|[A-Z]?\d{2})?$/.test(id);
// Keep the original APN spacing, including internal padding.
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13255\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
// Count only. Do not download other parcels or use the result to add any facts.
function countQuery(a) {
  return {
    dataset: [dataset],
    config: ['default'],
    split: ['train'],
    where: [
      `"county_fips"='13255' AND "last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`,
    ],
    length: ['0'],
  };
}
function saleCount(data) {
  if (
    data.error ||
    !Array.isArray(data.rows) ||
    data.rows.length ||
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train') ||
    !Number.isSafeInteger(data.num_rows_total) ||
    data.num_rows_total < 1
  )
    throw Error('Missing or conflicting sale count');
  return data.num_rows_total;
}
// Reject conflicting place codes. Never supply either field from the other.
function supportedPlace(city, zip) {
  const codes = {
    GRIFFIN: ['30223', '30224'],
    WILLIAMSON: ['30292'],
    HAMPTON: ['30228'],
    'LOCUST GROVE': ['30248'],
    BROOKS: ['30205'],
    'SUNNY SIDE': ['30284'],
    JACKSON: ['30233'],
  };
  return codes[city.trim().toUpperCase()]?.includes(zip);
}
function select(data, id) {
  const result = data.rows?.[0],
    a = result?.row;
  if (
    !valid(id) ||
    data.error ||
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train') ||
    data.num_rows_total !== 1 ||
    data.rows?.length !== 1 ||
    result.truncated_cells?.length !== 0 ||
    !Array.isArray(data.rows) ||
    !/^stp_[A-Za-z0-9]+$/.test(a?.id ?? '') ||
    (a.unit != null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '13255' ||
    a.state !== 'GA' ||
    typeof a.street !== 'string' ||
    !/^[1-9]\d*[a-z]? +[a-z0-9]/i.test(a.street.trim()) ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !supportedPlace(a.city, a.zip) ||
    typeof a.id !== 'string' ||
    !Array.isArray(result.truncated_cells) ||
    !['unit', 'property_type', 'year_built', 'sqft', 'lot_sqft', 'heating_type',
      'central_air', 'last_sold_date', 'last_sold_price'].every(k => Object.hasOwn(a, k)) ||
    ![null, true, false].includes(a.central_air)
  )
    throw Error(
      'Missing, truncated, ambiguous or conflicting Spalding property record',
    );
  const date = a.last_sold_date,
    price = a.last_sold_price;
  if (date === null && price === null) return a;
  if (
    typeof date !== 'string' ||
    date < '1800-01-01' ||
    ['1899-12-30', '1900-01-01'].includes(date) ||
    date > '2026-06-03' || // Last eligible sale in release 2026-12.
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (price !== null && (!Number.isSafeInteger(price) || price <= 0))
  )
    throw Error('Missing or invalid recorded sale');
  return a;
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    typeof id !== 'string' ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    !valid(id)
  )
    throw Error('Expected only a Spalding parcel_id string');

  async function get(q) {
    const request = { url, method: 'GET', multiValueQueryString: q };
    let response = await tools.http.request(request);
    // On a cold index the viewer can spend a request loading the dataset.
    for (
      let retry = 0;
      retry < 2 &&
      response.status === 503 &&
      response.json().error?.includes('index is loading');
      retry++
    )
      response = await tools.http.request(request);
    if (response.status !== 200)
      throw Error('Property dataset HTTP ' + response.status);
    return response;
  }
  const record = await get(query(id));
  const a = select(record.json(), id);
  await tools.capture.save('record', record);
  if (a.last_sold_price !== null) {
    const count = await get(countQuery(a));
    saleCount(count.json());
    await tools.capture.save('count', count);
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
