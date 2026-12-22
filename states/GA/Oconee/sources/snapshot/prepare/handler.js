// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Selected Oconee parcels, normalized sites and classifications. No allocated prices.
const url = 'https://datasets-server.huggingface.co/filter';
const dataset = 'realestatedataset/us-property-records';

// Oconee map and lot fields may have padding. Keep the supplied spelling first
// in the single request. Never combine rows or rewrite the returned identifier.
function valid(id) {
  return typeof id === 'string' &&
    /^(?:[A-Z]\d{2}[A-Z]{0,2}\d{3}[A-Z0-9]{0,3}|[A-Z] \d{2}(?: {1,2}|[A-Z] |[A-Z]{2})\d{3}(?: ?[A-Z0-9]{1,3})?)$/.test(id);
}
function spellings(id) {
  return id.includes(' ') ? [id, id.replaceAll(' ', '')] : [id];
}
function query(id) {
  const parcel = spellings(id).map(apn => `"parcel_apn"='${apn}'`).join(' OR ');
  return {
    dataset: [dataset], config: ['default'], split: ['train'],
    where: [`"county_fips"='13219' AND (${parcel})`], length: ['2'],
  };
}
function select(data, id) {
  const hit = data?.rows?.[0];
  const row = hit?.row;
  if (!row || data.error || data.num_rows_total !== 1 ||
      !Array.isArray(data.rows) || data.rows.length !== 1 ||
      !Array.isArray(hit.truncated_cells) || hit.truncated_cells.length ||
      (data.dataset != null && data.dataset !== dataset) ||
      (data.config != null && data.config !== 'default') ||
      (data.split != null && data.split !== 'train') ||
      typeof row.id !== 'string' || !/^stp_[A-Za-z0-9]+$/.test(row.id) ||
      row.county_fips !== '13219' || row.state !== 'GA' ||
      !spellings(id).includes(row.parcel_apn)) return null;
  return row;
}

export async function fetch({input, params, tools}) {
  const keys = Object.keys(input ?? {});
  const id = input?.[keys[0]];
  if (keys.length !== 1 || !['parcel_id', 'request_identifier'].includes(keys[0]) ||
      Object.keys(params ?? {}).length || !valid(id)) {
    throw Error('INVALID_PARCEL_SELECTOR');
  }
  const response = await tools.http.request({
    url, method: 'GET', multiValueQueryString: query(id),
  });
  if (response.status !== 200) throw Error('Property index HTTP ' + response.status);
  if (!select(response.json(), id)) throw Error('MISSING_OR_AMBIGUOUS_PARCEL');
  await tools.capture.save('record', response);
}
