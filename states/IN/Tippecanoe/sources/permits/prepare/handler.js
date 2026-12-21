// Tippecanoe County Assessor Hub, Building Permit Research Public Facing.
const url =
  'https://services5.arcgis.com/iQpWpOwgM71J6wag/arcgis/rest/services/PERMIT_TOOL_OUTPUT_PUBLIC/FeatureServer/0/query';
const fields = [
  'GlobalID',
  'IssueDate',
  'PermitNumber',
  'PermitType',
  'parcel_id',
  'PropertyStreet',
  'PropertyCity',
];
const valid = (id) =>
  typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
const query = (id) => ({
  where: ["GlobalID='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['false'],
  f: ['json'],
});
function iso(ms) {
  if (!Number.isSafeInteger(ms) || Math.abs(ms) > 8640000000000000)
    throw Error('INVALID_ISSUE_DATE');
  return new Date(ms).toISOString().slice(0, 10);
}
function day(s) {
  return typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && iso(Date.parse(s)) === s;
}
async function get(tools, q) {
  const r = await tools.http.request({ method: 'GET', url, multiValueQueryString: q });
  if (r.status !== 200) throw Error('PERMIT_HTTP_' + r.status);
  const j = r.json();
  if (!j || j.error) throw Error('INVALID_PERMIT_RESPONSE');
  return { r, j };
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !day(from) || !day(to) || from > to)
    throw Error('EXPECTED_DATES_ONLY');
  // ArcGIS publishes IssueDate as UTC. Use a half-open range for the inclusive window.
  const until = iso(Date.parse(to) + 86400000);
  const where = [`IssueDate >= DATE '${from}' AND IssueDate < DATE '${until}'`];
  const {
    j: { count },
  } = await get(tools, { where, returnCountOnly: ['true'], f: ['json'] });
  if (!Number.isSafeInteger(count) || count < 0) throw Error('INVALID_PERMIT_COUNT');
  const rows = [],
    seen = new Set();
  while (rows.length < count) {
    const { j } = await get(tools, {
      where,
      f: ['json'],
      returnGeometry: ['false'],
      outFields: ['GlobalID,IssueDate'],
      orderByFields: ['IssueDate ASC,GlobalID ASC'],
      resultOffset: [String(rows.length)],
      resultRecordCount: ['500'],
    });
    if (!Array.isArray(j.features) || !j.features.length) throw Error('INCOMPLETE_LIST');
    for (const f of j.features) {
      const { GlobalID: id, IssueDate: ms } = f.attributes ?? {};
      const issued = iso(ms);
      if (!valid(id) || seen.has(id.toLowerCase()) || issued < from || issued > to)
        throw Error('INVALID_OR_DUPLICATE_ROW');
      seen.add(id.toLowerCase());
      rows.push({ request_identifier: id, issue_time: String(ms) });
    }
    if (rows.length > count || Boolean(j.exceededTransferLimit) !== rows.length < count)
      throw Error('LIST_COUNT_CHANGED');
  }
  return { rows, portal_total: count, listed_count: rows.length, truncated: false, gaps: [] };
}
export async function fetch({ input, params, tools }) {
  const { request_identifier: id, issue_time: time } = input ?? {};
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {}).length !== 2 ||
    !valid(id) ||
    typeof time !== 'string' ||
    !/^\d{11,13}$/.test(time)
  )
    throw Error('INVALID_PERMIT_ROW');
  const { r, j } = await get(tools, query(id));
  const a = j.features?.[0]?.attributes;
  if (
    j.exceededTransferLimit ||
    j.features?.length !== 1 ||
    a?.GlobalID !== id ||
    !Number.isSafeInteger(a.IssueDate) ||
    String(a.IssueDate) !== time
  )
    throw Error('PERMIT_MISMATCH');
  await tools.capture.save('permit', r);
}
