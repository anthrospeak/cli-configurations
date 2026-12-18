const base = 'https://apps.larimer.org/api/assessor2/';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
const parcelId = (id) => typeof id === 'string' && /^(?!0{10})\d{10}$/.test(id);
function query(name, id, account) {
  if (name === 'property')
    return {
      method: 'GET',
      url: base + 'property/',
      multiValueQueryString: { prop: ['property'], parcel: [id] },
    };
  const year = name.match(/^levies(\d{4})$/)?.[1];
  return {
    method: 'GET',
    url: base + (year || name === 'propinfo' ? 'treasurer/' : ''),
    multiValueQueryString: {
      prop: [year ? 'taxdist' : name],
      accountno: [account],
      ...(year ? { yr: [year] } : {}),
    },
  };
}
function records(data) {
  if (!Array.isArray(data?.columns) || data.error || data.truncated)
    throw Error('Invalid assessor response');
  if (data.records === null && !data.columns.length) return [];
  if (
    !Array.isArray(data.records) ||
    data.records.length >= 500 ||
    data.records.some((r) => data.columns.some((k) => !Object.hasOwn(r, k)))
  )
    throw Error('Incomplete assessor rows');
  return data.records;
}
function identify(rows, id) {
  const r = rows[0];
  if (
    rows.length !== 1 ||
    !parcelId(id) ||
    r.parcelnb !== id ||
    !/^R\d{7}$/.test(r.accountno) ||
    r.accountno !== 'R' + r.schedulenum ||
    r.protected ||
    !clean(r.locationaddress)
  )
    throw Error('Expected one public Larimer real property account');
  return r;
}
function verify(rows, r) {
  const a = rows[0];
  if (
    rows.length !== 1 ||
    a.parcelnb !== r.parcelnb ||
    a.accountno !== r.accountno ||
    a.schedulenum !== r.schedulenum ||
    a.status !== 'A' ||
    a.field1 ||
    !['', '0'].includes(clean(a.mhspace)) ||
    clean(a.locationaddress) !== clean(r.locationaddress) ||
    clean(a.locationcity) !== clean(r.locationcity) ||
    a.locationzipcode !== r.zipcode ||
    a.taxarea !== r.taxarea ||
    clean(a.ownername1) !== clean(r.ownername1)
  )
    throw Error('Conflicting account or property address');
  return a;
}
function receiptQuery(number) {
  if (typeof number !== 'string' || !/^\d{5,13}$/.test(number))
    throw Error('Invalid reception number');
  return {
    method: 'GET',
    url: base + 'treasurer/',
    multiValueQueryString: { prop: ['doc'], receipts: [number] },
  };
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    !parcelId(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only a ten-digit parcel_id string');
  const id = input.parcel_id;
  async function get(name, account) {
    const res = await tools.http.request(
      name.startsWith('receipt') ? receiptQuery(name.slice(7)) : query(name, id, account),
    );
    if (res.status !== 200) throw Error(name + ' HTTP ' + res.status);
    const rows = records(res.json());
    await tools.capture.save(name, res);
    return rows;
  }
  const r = identify(await get('property'), id);
  const load = (name) => get(name, r.accountno);
  if ((await load('field1')).length) throw Error('Withheld account');
  const a = verify(await load('detail'), r);
  const sites = await load('multiple');
  if (
    sites.length !== 1 ||
    sites.some(
      (s) =>
        clean(s.locationaddress) !== clean(a.locationaddress) ||
        clean(s.mhspace) !== clean(a.mhspace),
    )
  )
    throw Error('Missing or multiple situs addresses');
  const history = await load('propinfo');
  if (!history.length) throw Error('No tax years');
  const seen = new Set();
  for (const t of history) {
    if (
      t.SCHEDULE_NUMBER !== a.schedulenum ||
      !/^(?:19|20)\d{2}$/.test(t.TAX_YEAR) ||
      seen.has(t.TAX_YEAR) ||
      !t.PROPERTY_ID ||
      t.PROPERTY_ID !== history[0].PROPERTY_ID
    )
      throw Error('Invalid tax schedule or year');
    seen.add(t.TAX_YEAR);
    const levies = await load('levies' + t.TAX_YEAR);
    if (levies.some((l) => l.TAX_YEAR !== t.TAX_YEAR || l.SCHEDULE_NUMBER !== a.schedulenum))
      throw Error('Conflicting taxing district');
  }
}
