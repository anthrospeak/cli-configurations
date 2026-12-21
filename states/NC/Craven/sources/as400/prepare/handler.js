// The six-character map segment includes significant spaces.
const valid = (id) =>
  typeof id === 'string' &&
  /^[1-9]-[A-Z0-9][A-Z0-9 -]{5}-[A-Z0-9][A-Z0-9-]{0,7}$/.test(id);

const url =
  'https://gis.cravencountync.gov/arcgis/rest/services/mMaps/Property/MapServer/26/query';
const fields = 'permitId,ISSDA,APPDAT,PARCID,PADDR,BPPTD,PMTFE';
const stamp = (s) => '  ' + s.slice(2).replaceAll('-', '');
function date(s) {
  if (typeof s !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(s)) return null;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s
    ? s
    : null;
}
function issue(s) {
  if (typeof s !== 'string' || !/^  \d{6}$/.test(s)) return null;
  return date('20' + s.slice(2, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6));
}
// OBJECTID is rebuilt by the county. Use the dated permit and trade instead.
function key(day, number, trade) {
  if (
    !date(day) ||
    typeof number !== 'string' ||
    !/^\d{1,2} +\d{8}$/.test(number) ||
    typeof trade !== 'string' ||
    !/^[A-Z0-9 ()&./-]{1,120}$/.test(trade)
  )
    return null;
  return [day, number, trade].join('|');
}
function split(id) {
  const [day, number, trade] = typeof id === 'string' ? id.split('|') : [];
  return typeof id === 'string' && key(day, number, trade) === id
    ? [day, number, trade]
    : null;
}
function request(id) {
  const [day, number, trade] = split(id);
  const where =
    "ISSDA='" +
    stamp(day) +
    "' AND permitId='" +
    number +
    "' AND BPPTD='" +
    trade +
    "'";
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  };
}
function detail(data, id) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    !data.features.length
  )
    return null;
  const first = data.features[0]?.attributes;
  for (const { attributes: a } of data.features) {
    if (
      !a ||
      !valid(a.PARCID) ||
      key(issue(a.ISSDA), a.permitId, a.BPPTD) !== id ||
      Object.keys(a).sort().join() !== fields.split(',').sort().join() ||
      Object.keys(a).some((k) => a[k] !== first[k])
    )
      return null;
  }
  return first;
}

async function read(tools, req) {
  const reply = await tools.http.request(req);
  if (reply.status !== 200) throw Error('PERMIT_HTTP_FAILURE');
  const data = reply.json();
  if (!data || data.error) throw Error('INVALID_PERMIT_RESPONSE');
  return { data, reply };
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !date(from) || !date(to) || from > to)
    throw Error('EXPECTED_DATES_ONLY');
  // AS400 uses two spaces followed by YYMMDD. This feed covers the 2000s.
  const where = [
    "ISSDA >= '" + stamp(from) + "' AND ISSDA <= '" + stamp(to) + "'",
  ];
  const {
    data: { count },
  } = await read(tools, {
    url,
    method: 'GET',
    multiValueQueryString: { where, returnCountOnly: ['true'], f: ['json'] },
  });
  if (!Number.isSafeInteger(count) || count < 0) throw Error('INVALID_COUNT');
  const trades = new Map();
  let received = 0;
  while (received < count) {
    const { data } = await read(tools, {
      url,
      method: 'GET',
      multiValueQueryString: {
        where,
        outFields: ['ISSDA,permitId,BPPTD'],
        orderByFields: ['ISSDA ASC,permitId ASC,BPPTD ASC'],
        resultOffset: [String(received)],
        resultRecordCount: ['200'],
        returnGeometry: ['false'],
        f: ['json'],
      },
    });
    if (!Array.isArray(data.features) || !data.features.length)
      throw Error('INCOMPLETE_LIST');
    for (const { attributes: a } of data.features) {
      const day = issue(a.ISSDA),
        id = key(day, a.permitId, a.BPPTD);
      if (!id || day < from || day > to) throw Error('INVALID_LIST_ROW');
      const row = trades.get(id) ?? {
        request_identifier: id,
        permit_number: a.permitId,
        source_date: day,
        source_rows: 0,
      };
      row.source_rows++;
      trades.set(id, row);
      received++;
    }
    if (received > count || (received === count && data.exceededTransferLimit))
      throw Error('COUNT_MISMATCH');
  }
  // The portal counts raw lines. Emit one fetch per distinct trade, with multiplicity.
  return [...trades.values()];
}
export async function fetch({ input, tools, params }) {
  const id = input?.request_identifier,
    parts = split(id);
  if (
    !parts ||
    Object.keys(input).sort().join() !==
      'permit_number,request_identifier,source_date,source_rows' ||
    parts[0] !== input.source_date ||
    parts[1] !== input.permit_number ||
    !Number.isSafeInteger(input.source_rows) ||
    input.source_rows < 1 ||
    Object.keys(params ?? {}).length
  )
    throw Error('EXPECTED_LIST_ROW');
  const { data, reply } = await read(tools, request(id));
  if (!detail(data, id) || data.features.length !== input.source_rows)
    throw Error('PERMIT_ROW_CHANGED');
  await tools.capture.save('as400', reply);
}
