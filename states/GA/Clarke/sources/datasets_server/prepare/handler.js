const url = 'https://datasets-server.huggingface.co/filter'
// RealEstateDataset.com, CC BY-NC 4.0. See https://realestatedataset.com/license
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records'
const valid = (id) =>
  typeof id === 'string' &&
  /^\d{3}[A-Z0-9]{0,2}[A-Z]?\d{3}[A-Z0-9]{0,4}$/.test(id) &&
  /[1-9]/.test(id)
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13059\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
})
// Check the same index for other parcels with this reported date and amount.
// A repeated amount cannot be attributed to this parcel without allocation evidence.
function considerationQuery(a) {
  return {
    ...query(a.parcel_apn),
    where: [
      `"county_fips"='13059' AND "last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`,
    ],
  }
}
function singleConsideration(result, a) {
  if (
    result.error ||
    !Number.isSafeInteger(result.num_rows_total) ||
    result.num_rows_total < 1 ||
    !Array.isArray(result.rows) ||
    result.rows.length !== Math.min(2, result.num_rows_total) ||
    result.rows.some(
      ({ row, truncated_cells }) =>
        truncated_cells?.length !== 0 ||
        row?.county_fips !== '13059' ||
        !row.parcel_apn ||
        row.last_sold_price !== a.last_sold_price ||
        row.last_sold_date !== a.last_sold_date,
    )
  )
    throw Error('Conflicting or missing price verification')
  if (result.num_rows_total !== 1) return false
  const hit = result.rows[0].row
  if (hit.id !== a.id || hit.parcel_apn !== a.parcel_apn)
    throw Error('Price lookup returned a different parcel')
  return true
}
function supportedPlace(city, zip) {
  const codes = {
    ATHENS: ['30601', '30602', '30605', '30606', '30607', '30609'],
    WINTERVILLE: ['30683'],
    BOGART: ['30622'],
    HULL: ['30646'],
    WATKINSVILLE: ['30677'],
  }
  const place = city.trim().toUpperCase()
  return Object.hasOwn(codes, place) && codes[place].includes(zip)
}
function select(data, id) {
  const result = data.rows?.[0],
    a = result?.row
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
    a.county_fips !== '13059' ||
    a.state !== 'GA' ||
    typeof a.street !== 'string' ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !supportedPlace(a.city, a.zip) ||
    !Object.hasOwn(a, 'unit')
  )
    throw Error('Missing, truncated, ambiguous or conflicting Clarke property record')
  const date = a.last_sold_date,
    price = a.last_sold_price
  if (
    typeof date !== 'string' ||
    date < '1800-01-01' ||
    date === '1899-12-30' ||
    date > '2026-06-03' || // Last eligible sale in release 2026-12.
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (price !== null && (!Number.isSafeInteger(price) || price <= 0))
  )
    throw Error('Missing or invalid recorded sale')
  return a
}

async function acquireParcel({ input, params, tools }) {
  const raw = input?.parcel_id
  if (typeof raw !== 'string' || !/^\d{3}[A-Z0-9]{0,2} {0,4}[A-Z0-9]+$/.test(raw))
    throw Error('Invalid Clarke parcel')
  // The mirror removes the county map/block separator and field padding.
  const id = raw.replaceAll(' ', '')
  if (
    typeof id !== 'string' ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    !valid(id)
  )
    throw Error('Expected only a Clarke parcel_id string')

  const request = { url, method: 'GET', multiValueQueryString: query(id) }
  let response = await tools.http.request(request)
  // On a cold index the viewer can spend a request loading the dataset.
  for (
    let retry = 0;
    retry < 2 && response.status === 503 && response.json().error?.includes('index is loading');
    retry++
  )
    response = await tools.http.request(request)
  if (response.status !== 200) throw Error('Property dataset HTTP ' + response.status)
  const a = select(response.json(), id)
  await tools.capture.save('record', response)
  if (a.last_sold_price !== null) {
    const check = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: considerationQuery(a),
    })
    if (check.status !== 200) throw Error('Price lookup HTTP ' + check.status)
    singleConsideration(check.json(), a)
    await tools.capture.save('consideration', check)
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
