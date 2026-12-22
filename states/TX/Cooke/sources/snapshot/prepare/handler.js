// RealEstateDataset.com, U.S. Property Records, 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Direct lookup by the mirror's zero-based row index, guarded by the source ID
// and verbatim APN. Never treat an offset as a persistent parcel identifier.
const url = 'https://datasets-server.huggingface.co/rows';
function selector(key) {
  if (typeof key !== 'string' || /[\r\n]/.test(key)) return null;
  const m = /^(\d{9}):(stp_[a-zA-Z0-9]{10}):((?!0+$)(?:\d{1,6}|\d{12}))$/.exec(key);
  // TX shard interval in this release, from the publisher's per-state counts.
  if (!m || m[1] < '116383725' || m[1] >= '128288993') return null;
  return { offset: m[1], id: m[2], apn: m[3] };
}
const query = (key) => ({
  dataset: ['realestatedataset/us-property-records'],
  config: ['default'],
  split: ['train'],
  offset: [key.offset],
  length: ['1'],
});
const columns =
  'id street unit city state zip lat lng parcel_apn county_fips property_type beds baths sqft lot_sqft year_built heating_type central_air pool garage waterfront fireplace basement last_sold_price last_sold_date'.split(
    ' ',
  );
function matches(data, key) {
  const rec = data?.rows?.[0],
    a = rec?.row;
  return (
    data != null &&
    !Array.isArray(data) &&
    Object.keys(data).every((name) =>
      [
        'features',
        'rows',
        'num_rows_total',
        'num_rows_per_page',
        'partial',
        'dataset',
        'config',
        'split',
      ].includes(name),
    ) &&
    Object.keys(rec ?? {}).every((name) => ['row_idx', 'row', 'truncated_cells'].includes(name)) &&
    data?.partial === false &&
    data.num_rows_total === 140494284 &&
    ['dataset', 'config', 'split'].every(
      (k) => !Object.hasOwn(data, k) || data[k] === query(key)[k][0],
    ) &&
    Array.isArray(data.rows) &&
    data.rows.length === 1 &&
    Number.isSafeInteger(rec?.row_idx) &&
    String(rec.row_idx) === key.offset &&
    Array.isArray(rec.truncated_cells) &&
    rec.truncated_cells.length === 0 &&
    a?.id === key.id &&
    a.parcel_apn === key.apn &&
    a.county_fips === '48097' &&
    a.state === 'TX' &&
    Array.isArray(data.features) &&
    data.features.length === columns.length &&
    Object.keys(a).length === columns.length &&
    columns.every(
      (name, i) =>
        Object.hasOwn(a, name) &&
        data.features[i]?.name === name &&
        data.features[i].feature_idx === i,
    )
  );
}

export async function fetch({ input, params, tools }) {
  const key = selector(input?.request_identifier);
  if (!key || Array.isArray(input) || Object.keys(input).length !== 1 || Object.keys(params ?? {}).length)
    throw Error('INVALID_ROW_SELECTOR');
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(key),
  });
  let data;
  try {
    if (response.status === 200) data = response.json();
  } catch {
    throw Error('INVALID_SNAPSHOT_RESPONSE');
  }
  if (!matches(data, key))
    throw Error('INVALID_SNAPSHOT_RESPONSE');
  await tools.capture.save('record', response);
}
