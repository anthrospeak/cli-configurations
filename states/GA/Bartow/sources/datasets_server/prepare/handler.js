const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, CC BY-NC 4.0. See https://realestatedataset.com/license
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
const valid = (id) => typeof id === 'string' && /^[A-Z0-9]{11,23}$/.test(id);
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13015\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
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
    !a?.id ||
    !Array.isArray(data.rows) ||
    !Array.isArray(result.truncated_cells) ||
    (a.unit !== null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '13015' ||
    a.state !== 'GA' ||
    typeof a.street !== 'string' ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !/^30\d{3}$/.test(a.zip)
  )
    throw Error('Missing, truncated, ambiguous or conflicting Bartow sales record');
  const date = a.last_sold_date,
    price = a.last_sold_price;
  if (
    !/^(?:18|19|20)\d{2}-\d{2}-\d{2}$/.test(date) ||
    date === '1899-12-30' ||
    date === '1900-01-01' ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (price !== null && (!Number.isSafeInteger(price) || price <= 0))
  )
    throw Error('Missing or invalid recorded sale');
  return a;
}

async function acquireParcel({ input, params, tools }) {
  const raw = input?.parcel_id;
  if (
    typeof raw !== 'string' ||
    !/^(?:[A-Z0-9]{11,23}|[A-Z0-9]{4,6}-[A-Z0-9]{4,5}-[A-Z0-9]{3,6})$/.test(raw)
  )
    throw Error('Expected only a Bartow parcel_id string');
  const id = raw.replace(/-/g, '');
  if (
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    !valid(id)
  )
    throw Error('Expected only a Bartow parcel_id string');

  const request = { url, method: 'GET', multiValueQueryString: query(id) };
  let response = await tools.http.request(request);
  // On a cold index the viewer can spend a request loading the dataset.
  for (
    let retry = 0;
    retry < 2 && response.status === 503 && response.json().error?.includes('index is loading');
    retry++
  )
    response = await tools.http.request(request);
  if (response.status !== 200) throw Error('Sales dataset HTTP ' + response.status);
  select(response.json(), id);
  await tools.capture.save('sale', response);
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
