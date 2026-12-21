const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Selected parcels, normalized situs and categories, withheld ambiguous prices.
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13127\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
// Count only. Do not download other parcels or use the result to add any facts.
function countQuery(a) {
  return {
    dataset: [dataset],
    config: ['default'],
    split: ['train'],
    where: [
      `"county_fips"='13127' AND "last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`,
    ],
    length: ['0'],
  };
}

// CSV and legacy direct selectors may use either printed form of this APN.
function selector(input, params) {
  const keys = Object.keys(input ?? {});
  if (
    !keys.length ||
    Array.isArray(input) ||
    Object.keys(params ?? {}).length ||
    keys.some(
      (k) =>
        !['request_identifier', 'parcel_id'].includes(k) ||
        typeof input[k] !== 'string' ||
        !/^0[1-9]-?\d{5}$/.test(input[k]),
    )
  )
    throw Error('Expected a Glynn request_identifier or parcel_id string');
  const ids = keys.map((k) => input[k].replace('-', ''));
  if (ids[0] !== ids.at(-1)) throw Error('Conflicting Glynn identifiers');
  return ids[0];
}

export async function fetch({ input, params, tools }) {
  const id = selector(input, params);
  async function get(name, q) {
    const request = { url, method: 'GET', multiValueQueryString: q };
    let response = await tools.http.request(request);
    for (let attempt = 0; attempt < 2 && response.status === 503; attempt++)
      response = await tools.http.request(request);
    if (response.status !== 200) throw Error('Property dataset HTTP ' + response.status);
    await tools.capture.save(name, response);
    return response.json();
  }

  // Never select among duplicate APNs. Only a unique record can drive a count.
  const data = await get('record', query(id));
  if (
    data?.error ||
    data?.num_rows_total !== 1 ||
    !Array.isArray(data.rows) ||
    data.rows.length !== 1 ||
    data.rows[0]?.truncated_cells?.length !== 0
  )
    return;
  const a = data.rows[0].row;
  if (
    a?.parcel_apn !== id ||
    a.county_fips !== '13127' ||
    a.state !== 'GA' ||
    typeof a.last_sold_date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(a.last_sold_date) ||
    !Number.isSafeInteger(a.last_sold_price) ||
    a.last_sold_price <= 0
  )
    return;
  await get('count', countQuery(a));
}
