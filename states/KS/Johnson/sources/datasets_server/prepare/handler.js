const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, CC BY-NC 4.0. See https://creativecommons.org/licenses/by-nc/4.0/
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
const valid = (id) =>
  typeof id === 'string' && /^[A-Z][PF][A-Z0-9]{6,10}-?[A-Z0-9]{3,6}$/.test(id);
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'20091\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
// FIPS alone is insufficient. This release also contains out-of-state rows.
function supportedPlace(city, zip) {
  const places = [
    'OVERLAND PARK',
    'OLATHE',
    'LENEXA',
    'SHAWNEE',
    'LEAWOOD',
    'PRAIRIE VILLAGE',
    'MISSION',
    'MERRIAM',
    'GARDNER',
    'SPRING HILL',
    'DE SOTO',
    'EDGERTON',
    'ROELAND PARK',
    'FAIRWAY',
    'MISSION HILLS',
    'WESTWOOD',
    'WESTWOOD HILLS',
    'LAKE QUIVIRA',
    'MISSION WOODS',
    'STILWELL',
    'BUCYRUS',
    'SHAWNEE MISSION',
  ];
  return (
    places.includes(city.trim().toUpperCase()) &&
    /^(?:660(?:13|18|21|30|31|61|62|83|85)|662(?:0[1-9]|1[0-9]|2[01347]|5[01]))$/.test(
      zip,
    )
  );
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
    a.county_fips !== '20091' ||
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    a.lat <= 38.73 ||
    a.lat >= 39.07 ||
    a.lng <= -95.07 ||
    a.lng >= -94.6 ||
    a.state !== 'KS' ||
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
      'Missing, truncated, ambiguous or conflicting Johnson property record',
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
    throw Error('Expected only a Johnson parcel_id string');

  const request = { url, method: 'GET', multiValueQueryString: query(id) };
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
  select(response.json(), id);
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
