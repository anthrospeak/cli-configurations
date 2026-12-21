const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, CC BY-NC 4.0. See https://realestatedataset.com/license
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!0+$)(?=\d{3})[A-Z0-9]{12}(?:[A-Z0-9]{2})?$/.test(id);
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'21111\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
// The mirror includes some out-of-state records under this FIPS.
function supportedPlace(city, zip) {
  return (
    /^[A-Z][A-Z '-]+$/i.test(city.trim()) &&
    /^(?:402\d\d|400(?:14|23|25|27|41|59)|401(?:18|77))$/.test(zip) &&
    !/^(?:UNK|UNKNOWN|NONE|N A|NA|NULL|UNASSIGNED|TBD)$/i.test(city.trim())
  );
}
// Check the reported consideration within the same publisher and county.
// Repeated amounts on one day may reflect a single multi-parcel sale.
function consideration(a) {
  return {
    ...query(a.parcel_apn),
    where: [
      '"county_fips"=\'21111\' AND "last_sold_date"=\'' +
        a.last_sold_date +
        '\' AND "last_sold_price"=' +
        a.last_sold_price,
    ],
  };
}
function unique(data, a) {
  if (
    data.error ||
    !Number.isSafeInteger(data.num_rows_total) ||
    data.num_rows_total < 1 ||
    data.rows?.length !== Math.min(data.num_rows_total, 2) ||
    data.rows.some(
      (x) =>
        x.truncated_cells?.length !== 0 ||
        x.row.county_fips !== '21111' ||
        x.row.last_sold_date !== a.last_sold_date ||
        x.row.last_sold_price !== a.last_sold_price,
    )
  )
    throw Error('Invalid consideration check');
  if (data.num_rows_total > 1) return false;
  const hit = data.rows[0].row;
  if (Object.keys(a).some((k) => a[k] !== hit[k]))
    throw Error('Inconsistent sale identity');
  return true;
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
    !/^stp_[A-Za-z0-9]+$/.test(a?.id ?? '') ||
    (a.unit != null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '21111' ||
    a.state !== 'KY' ||
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    a.lat < 37.98 ||
    a.lat > 38.41 ||
    a.lng < -85.98 ||
    a.lng > -85.39 ||
    /\b(?:UNKNOWN|TBD|NONE|UNASSIGNED|UNNAMED|REDACTED|UNAVAILABLE)\b/i.test(
      a.street,
    ) ||
    typeof a.street !== 'string' ||
    !/^[1-9]\d*[a-z]? +[a-z0-9]/i.test(a.street.trim()) ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !supportedPlace(a.city, a.zip) ||
    !Object.hasOwn(a, 'unit')
  )
    throw Error(
      'Missing, truncated, ambiguous or conflicting Jefferson property record',
    );
  const date = a.last_sold_date,
    price = a.last_sold_price;
  if (date === null && price === null) return a;
  if (
    typeof date !== 'string' ||
    date < '1800-01-01' ||
    date === '1899-12-30' ||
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
    throw Error('Expected only a Jefferson parcel_id string');

  async function read(q) {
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
  const response = await read(query(id));
  const sale = select(response.json(), id);
  if (sale.last_sold_price !== null) {
    const check = await read(consideration(sale));
    unique(check.json(), sale);
    await tools.capture.save('consideration', check);
  }
  await tools.capture.save('record', response);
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
