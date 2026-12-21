const feed = 'residential';
const url =
  'https://services7.arcgis.com/RLKshC6KfXm2kCVy/arcgis/rest/services/ADR_Residential_Permits_All_Years_View/FeatureServer/0/query';
const issue = 'USER_Permit_Issue_Date';
const fields = [
  'USER_Permit_Number',
  issue,
  'USER_Parcel_Number',
  'USER_Address',
  'USER_Permit_Type',
  'USER_Permit_Work_Class',
  'USER_Permit_Status',
  'USER_Permit_Application_Date',
  'USER_Permit_Finaled_Date',
];
function date(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}
function day(t) {
  return Number.isSafeInteger(t) &&
    t >= Date.UTC(1900, 0, 1) &&
    t < Date.UTC(2100, 0, 1)
    ? new Date(t).toISOString().slice(0, 10)
    : null;
}
function number(n) {
  return (
    typeof n === 'string' &&
    /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(n) &&
    n.length <= 48
  );
}
function request(q) {
  return { method: 'GET', url, multiValueQueryString: { ...q, f: ['json'] } };
}
function query(id) {
  return request({
    where: ["USER_Permit_Number='" + id + "'"],
    outFields: [fields.join(',')],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
  });
}
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.USER_Permit_Number === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
async function read(tools, req) {
  const response = await tools.http.request(req);
  if (response.status !== 200) throw Error('PERMIT_HTTP_ERROR');
  const data = response.json();
  if (!data || data.error) throw Error('INVALID_PERMIT_RESPONSE');
  return { response, data };
}
export async function list({ from, to, params, tools }) {
  if (!date(from) || !date(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('EXPECTED_DATES_ONLY');
  // Both county layers report UTC. Bound the inclusive window by the next midnight.
  const next = new Date(Date.parse(to + 'T00:00:00Z') + 86400000)
    .toISOString()
    .slice(0, 10);
  const where = [
    issue + " >= DATE '" + from + "' AND " + issue + " < DATE '" + next + "'",
  ];
  const {
    data: { count },
  } = await read(tools, request({ where, returnCountOnly: ['true'] }));
  if (!Number.isSafeInteger(count) || count < 0) throw Error('INVALID_COUNT');
  const rows = [],
    seen = new Set();
  while (rows.length < count) {
    const { data } = await read(
      tools,
      request({
        where,
        outFields: ['USER_Permit_Number,' + issue],
        returnGeometry: ['false'],
        orderByFields: [issue + ' ASC,USER_Permit_Number ASC'],
        resultOffset: [String(rows.length)],
        resultRecordCount: ['200'],
      }),
    );
    if (!Array.isArray(data.features) || !data.features.length)
      throw Error('INCOMPLETE_LIST');
    for (const f of data.features) {
      const id = f?.attributes?.USER_Permit_Number,
        issued = day(f?.attributes?.[issue]);
      if (
        !number(id) ||
        !issued ||
        issued < from ||
        issued > to ||
        seen.has(id)
      )
        throw Error('INVALID_LIST_ROW');
      seen.add(id);
      rows.push({ request_identifier: id, issued, feed });
    }
    if (
      rows.length > count ||
      (rows.length === count && data.exceededTransferLimit)
    )
      throw Error('COUNT_MISMATCH');
  }
  return {
    rows,
    portal_total: count,
    listed_count: rows.length,
    truncated: false,
    gaps: [],
  };
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier;
  if (
    !number(id) ||
    !date(input.issued) ||
    input.feed !== feed ||
    Object.keys(input).length !== 3 ||
    Object.keys(params ?? {}).length
  )
    throw Error('EXPECTED_LIST_ROW');
  const { data, response } = await read(tools, query(id));
  if (
    !exact(data, id) ||
    day(data.features[0].attributes[issue]) !== input.issued
  )
    throw Error('PERMIT_CHANGED');
  await tools.capture.save(feed, response);
}
