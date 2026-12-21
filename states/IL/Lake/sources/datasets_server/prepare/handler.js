const url = 'https://datasets-server.huggingface.co/filter'
// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Selected parcels, normalized situs and categories, withheld ambiguous prices.
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records'
const valid = (id) =>
  typeof id === 'string' && /^(?!0{10})\d{10}(?:\d{4})?$/.test(id)
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'17097\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
})
// Count only. Do not download other parcels or use the result to add any facts.
function countQuery(a) {
  return {
    dataset: [dataset],
    config: ['default'],
    split: ['train'],
    where: [
      `"county_fips"='17097' AND "last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`,
    ],
    length: ['0'],
  }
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
    throw Error('Missing or conflicting sale count')
  return data.num_rows_total
}
function select(data, id) {
  const result = data.rows?.[0],
    a = result?.row
  if (
    !valid(id) ||
    !Array.isArray(data.rows) ||
    data.error ||
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train') ||
    data.num_rows_total !== 1 ||
    data.rows?.length !== 1 ||
    !Array.isArray(result.truncated_cells) ||
    result.truncated_cells.length !== 0 ||
    !/^stp_[A-Za-z0-9]+$/.test(a?.id ?? '') ||
    (a.unit != null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '17097' ||
    a.state !== 'IL' ||
    typeof a.street !== 'string' ||
    !/^[1-9]\d*[a-z]? +[a-z0-9]/i.test(a.street.trim()) ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !/^600\d\d$/.test(a.zip) ||
    !/^[A-Za-z][A-Za-z '.-]*$/.test(a.city.trim()) ||
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    a.lat < 42.14 ||
    a.lat > 42.51 ||
    a.lng < -88.23 ||
    a.lng > -87.72 ||
    !Object.hasOwn(a, 'unit')
  )
    throw Error(
      'Missing, truncated, ambiguous or conflicting Lake property record',
    )
  const date = a.last_sold_date,
    price = a.last_sold_price
  if (date === null && price === null) return a
  if (
    typeof date !== 'string' ||
    date < '1800-01-01' ||
    ['1899-12-30', '1900-01-01'].includes(date) ||
    date > '2026-06-03' || // Last eligible sale in release 2026-12.
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (price !== null && (!Number.isSafeInteger(price) || price < 1000))
  )
    throw Error('Missing or invalid recorded sale')
  return a
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    !valid(id)
  )
    throw Error('Expected only a Lake parcel_id string')

  async function get(q) {
    const request = { url, method: 'GET', multiValueQueryString: q }
    let response = await tools.http.request(request)
    // On a cold index the viewer can spend a request loading the dataset.
    for (
      let retry = 0;
      retry < 2 &&
      response.status === 503 &&
      response.json().error?.includes('index is loading');
      retry++
    )
      response = await tools.http.request(request)
    if (response.status !== 200)
      throw Error('Property dataset HTTP ' + response.status)
    return response
  }
  const record = await get(query(id))
  const a = select(record.json(), id)
  await tools.capture.save('record', record)
  if (a.last_sold_price !== null) {
    const count = await get(countQuery(a))
    saleCount(count.json())
    await tools.capture.save('count', count)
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
