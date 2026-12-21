const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, CC BY-NC 4.0. See https://realestatedataset.com/license
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
// Match only the compact APN actually indexed by this source.
const valid = (id) =>
  typeof id === 'string' && /^(?!0+$)\d{9,10}$/.test(id);
// Validate the reported pair without filling in either field.
function supportedPlace(city, zip) {
  const postal = {
    DALTON: ['30720', '30721'],
    COHUTTA: ['30710'],
    VARNELL: ['30756'],
    ROCKY_FACE: ['30740'],
    TUNNEL_HILL: ['30755'],
    RESACA: ['30735'],
    RINGGOLD: ['30736'],
  };
  return postal[city.trim().toUpperCase().replace(/ +/g, '_')]?.includes(zip) === true;
}
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13313\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
// The snapshot has no deed allocation or multi-parcel flag. A unique price
// within a partial index would not prove allocation to this parcel.
const allowed = new Set(
  'id street unit city state zip lat lng parcel_apn county_fips property_type beds baths sqft lot_sqft year_built heating_type central_air pool garage waterfront fireplace basement last_sold_price last_sold_date'.split(' '),
);
function select(data, id) {
  const result = data?.rows?.[0],
    a = result?.row;
  if (
    !valid(id) ||
    !data ||
    data.error ||
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train') ||
    data.num_rows_total !== 1 ||
    data.rows?.length !== 1 ||
    !Array.isArray(result?.truncated_cells) ||
    result.truncated_cells.length !== 0 ||
    !Array.isArray(data.rows) ||
    typeof a?.id !== 'string' ||
    !/^stp_[A-Za-z0-9]+$/.test(a?.id ?? '') ||
    (a.unit != null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '13313' ||
    a.state !== 'GA' ||
    typeof a.street !== 'string' ||
    !/^[1-9]\d*[a-z]? +[a-z0-9]/i.test(a.street.trim()) ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !/^[A-Z][A-Z .'-]+$/i.test(a.city.trim()) ||
    !supportedPlace(a.city, a.zip) ||
    /[\r\n]/.test(a.street) ||
    !Object.hasOwn(a, 'unit') ||
    ![true, false, null].includes(a.central_air) ||
    (a.heating_type !== null && typeof a.heating_type !== 'string') ||
    Object.keys(a).length !== allowed.size ||
    Object.keys(a).some((k) => !allowed.has(k))
  )
    throw Error(
      'Missing, truncated, ambiguous or conflicting Whitfield property record',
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
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (price !== null && (!Number.isSafeInteger(price) || price < 0))
  )
    throw Error('Missing or invalid recorded sale');
  return a;
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.parcel_id ?? input?.request_identifier;
  if (
    !valid(id) ||
    keys.length !== 1 ||
    keys.some(
      (k) =>
        !['parcel_id', 'request_identifier'].includes(k) || input[k] !== id,
    ) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected one Whitfield parcel identifier as a string');

  const request = { url, method: 'GET', multiValueQueryString: query(id) };
  let record = await tools.http.request(request);
  // The mirror temporarily reports ResponseNotReady as its index loads.
  // Allow one paced retry of the identical request, never a broader query.
  if (
    record.status === 503 &&
    record.headers?.['x-error-code'] === 'ResponseNotReady'
  ) {
    await new Promise((resolve) => setTimeout(resolve, 20000));
    record = await tools.http.request(request);
  }
  if (record.status !== 200)
    throw Error('Property dataset HTTP ' + record.status);
  select(record.json(), id);
  await tools.capture.save('record', record);
}
