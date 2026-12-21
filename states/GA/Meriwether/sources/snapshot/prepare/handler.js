const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, CC BY-NC 4.0. See https://realestatedataset.com/license
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!0+$)(?:\d{3}[A-Z]{0,2}|[A-Z]{1,2}\d{2}[A-Z]?)\d{3}[A-Z]?(?:\d{3}[A-Z]?)?$/.test(id);
// Use the compact APN exactly as indexed by this publisher.
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13199\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
// Check both reported fields independently of any GIS evidence.
function supportedPlace(city, zip) {
  const codes = {
    HOGANSVILLE: '30230',
    MANCHESTER: '31816',
    LUTHERSVILLE: '30251',
    WOODBURY: '30293',
    'PINE MOUNTAIN': '31822',
    GREENVILLE: '30222',
    GAY: '30218',
    'WARM SPRINGS': '31830',
    'PINE MOUNTAIN VALLEY': '31823',
    'WAVERLY HALL': '31831',
    HARALSON: '30229',
    SENOIA: '30276',
    GRANTVILLE: '30220',
    MORELAND: '30259',
  };
  return codes[city.trim().toUpperCase()] === zip;
}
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
    a.county_fips !== '13199' ||
    a.state !== 'GA' ||
    typeof a.street !== 'string' ||
    !/^[1-9]\d*[a-z]? +[a-z0-9]/i.test(a.street.trim()) ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !supportedPlace(a.city, a.zip) ||
    !Object.hasOwn(a, 'unit') ||
    /[\r\n]/.test(a.street) ||
    ![true, false, null].includes(a.central_air) ||
    (a.heating_type !== null && typeof a.heating_type !== 'string') ||
    Object.keys(a).some(
      (k) =>
        !'id street unit city state zip lat lng parcel_apn county_fips property_type beds baths sqft lot_sqft year_built heating_type central_air pool garage waterfront fireplace basement last_sold_price last_sold_date'
          .split(' ')
          .includes(k),
    )
  )
    throw Error('Missing, truncated, ambiguous or conflicting Meriwether property record');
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
    keys.some((k) => !['parcel_id', 'request_identifier'].includes(k) || input[k] !== id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected one Meriwether parcel identifier as a string');

  async function get(q) {
    const request = { url, method: 'GET', multiValueQueryString: q };
    const response = await tools.http.request(request);
    if (response.status !== 200) throw Error('Property dataset HTTP ' + response.status);
    return response;
  }
  const record = await get(query(id));
  select(record.json(), id);
  await tools.capture.save('record', record);
}
