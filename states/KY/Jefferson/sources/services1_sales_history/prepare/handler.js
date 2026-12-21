// Louisville Metro Urban Parcels (2024 planning snapshot). The four layers
// overlap. Project the complete transfer series and parcel details without
// collecting current owners or their mailing addresses.
const url =
  'https://services1.arcgis.com/79kfd2K6fskCAkyg/arcgis/rest/services/Urban_Parcels/FeatureServer/query';
const columns =
  'PARCELID,PARCELID_1,BLOCK,LOT,SUBLOT,BLOCKLOT,BLOCK_1,LOT_1,SUBLOT_1,BLOCKLOT_1,LRSN,LRSN_1,PROP_ADDRE,PROP_HOUSE,PROP_DIR,PROP_STREE,PROP_STR_1,UNIT,SUBDIVISIO,UNIT_COUNT,ZONING_COD,DEED_BOOK1,DEED_PAGE1,TRANSFER_D,CONSIDERAT,TRANSFER_T,STATE_VALI,PVA_VALID1,DEED_BOOK2,DEED_PAGE2,TRANSFER_1,CONSIDER_1,TRANSFER_2,STATE_VA_1,PVA_VALID2,DEED_BOOK3,DEED_PAGE3,TRANSFER_3,CONSIDER_2,TRANSFER_4,STATE_VA_2,PVA_VALID3,REM_DEEDBO,REM_DEEDPA,REM_DEEDDA';
const valid = (id) =>
  typeof id === 'string' && /^(?!0{12}$)\d{3}[A-Z0-9]{9}$/.test(id);
function request(where, outFields) {
  const defs = [0, 1, 2, 3].map((layerId) => ({ layerId, where, outFields }));
  const body =
    'f=json&returnGeometry=false&layerDefs=' +
    encodeURIComponent(JSON.stringify(defs)).replace(/'/g, '%27');
  return {
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  };
}
const primary = (id) => request("PARCELID='" + id + "'", columns);
function rows(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.layers) ||
    data.layers.length !== 4 ||
    data.layers
      .map((x) => x.id)
      .sort()
      .join() !== '0,1,2,3' ||
    data.layers.some(
      (x) => x.error || x.exceededTransferLimit || !Array.isArray(x.features),
    )
  )
    throw Error('Incomplete Urban Parcels query');
  return data.layers.flatMap((x) => x.features.map((f) => f.attributes));
}
const parts = [
  ['TRANSFER_D', 'CONSIDERAT'],
  ['TRANSFER_1', 'CONSIDER_1'],
  ['TRANSFER_3', 'CONSIDER_2'],
];
function select(data, id) {
  const all = rows(data),
    a = all[0];
  if (
    !a ||
    !valid(id) ||
    a.PARCELID !== id ||
    a.PARCELID_1 !== id ||
    !a.LRSN ||
    a.LRSN !== a.LRSN_1 ||
    a.BLOCK + a.LOT + a.SUBLOT !== id ||
    a.BLOCKLOT !== a.BLOCK + a.LOT ||
    ['BLOCK', 'LOT', 'SUBLOT', 'BLOCKLOT'].some((k) => a[k] !== a[k + '_1']) ||
    all.some((r) =>
      columns.split(',').some((k) => !Object.hasOwn(r, k) || r[k] !== a[k]),
    )
  )
    throw Error('Missing or inconsistent planning parcel');
  if (
    !a.PROP_ADDRE?.trim() ||
    a.REM_DEEDDA !== a.TRANSFER_D ||
    a.REM_DEEDBO !== a.DEED_BOOK1 ||
    a.REM_DEEDPA !== a.DEED_PAGE1
  )
    throw Error('Conflicting parcel address or latest deed');
  const sales = [];
  for (const [i, [dateKey, priceKey]] of parts.entries()) {
    const date = a[dateKey],
      price = a[priceKey],
      n = i + 1,
      book = a['DEED_BOOK' + n].trim(),
      page = a['DEED_PAGE' + n].trim();
    if (
      (date === -2208988800000 || date === -2209161600000 || date === null) &&
      !book &&
      !page &&
      !price
    )
      continue;
    if (
      !Number.isSafeInteger(date) ||
      date <= Date.UTC(1900, 0, 1) ||
      date >= Date.UTC(2025, 0, 1) ||
      date % 86400000 ||
      (price !== null && (!Number.isFinite(price) || price < 0)) ||
      !(/^[A-Z0-9]+$/.test(book) && /^[A-Z0-9]+$/.test(page)) ||
      sales.some((s) => s.date < date || (s.book === book && s.page === page))
    )
      throw Error('Invalid date, price or conflicting deed reference');
    sales.push({ date, price, book, page });
  }
  if (!sales.length) throw Error('No dated Urban Parcels transfer');
  return { a, sales };
}
// Match book/page across every transfer position, including other layers.
// Do not assign a shared deed's price to each parcel.
function references(sales) {
  const where = sales
    .flatMap((s) =>
      [1, 2, 3].map(
        (n) =>
          '(DEED_BOOK' +
          n +
          "='" +
          s.book +
          "' AND DEED_PAGE" +
          n +
          "='" +
          s.page +
          "')",
      ),
    )
    .join(' OR ');
  return request(
    where,
    'PARCELID,DEED_BOOK1,DEED_PAGE1,DEED_BOOK2,DEED_PAGE2,DEED_BOOK3,DEED_PAGE3',
  );
}
function check(data, id, sales) {
  const matches = rows(data);
  const has = (a, s) =>
    [1, 2, 3].some(
      (n) =>
        a['DEED_BOOK' + n]?.trim() === s.book &&
        a['DEED_PAGE' + n]?.trim() === s.page,
    );
  if (matches.some((a) => !valid(a.PARCELID) || !sales.some((s) => has(a, s))))
    throw Error('Unexpected deed comparison');
  return sales.map((s) => {
    const parcels = new Set(
      matches.filter((a) => has(a, s)).map((a) => a.PARCELID),
    );
    if (!parcels.has(id)) throw Error('Missing matching deed');
    return parcels.size === 1;
  });
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    !valid(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id is accepted');
  async function read(q) {
    const reply = await tools.http.request(q);
    if (reply.status !== 200) throw Error('Urban Parcels HTTP ' + reply.status);
    return reply;
  }
  const parcel = await read(primary(id));
  const { sales } = select(parcel.json(), id);
  const deeds = await read(references(sales));
  check(deeds.json(), id, sales);
  await tools.capture.save('parcel', parcel);
  await tools.capture.save('deeds', deeds);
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
