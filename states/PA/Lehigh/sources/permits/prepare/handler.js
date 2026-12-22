// Allentown EnerGov building permits. ISSUEDATE is a UTC calendar date.
// Do not bind work to OBJECTID, which may change on refresh.
const capture = 'permits';
const url =
  'https://services1.arcgis.com/WUqVDRuvIiIiH2Pl/arcgis/rest/services/EnerGov_Building_Permits_Current/FeatureServer/0/query';
const fields =
  'PERMITNUMBER,TYPE,WORKCLASS,APPLYDATE,ISSUEDATE,STATUSNAME,ADDRESSLINE1,PREDIRECTION,ADDRESSLINE2,STREETTYPE,POSTDIRECTION,UNITORSUITE,CITY,STATE,POSTALCODE,PARCELNUMBER';

const validAccount = (id) => typeof id === 'string' && /^(?!0+$)[0-9]{9}$/.test(id);
function exact(obj, fields) {
  return obj && Object.keys(obj).sort().join() === fields.split(',').sort().join();
}
function single(data, fields) {
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    exact(data.features[0]?.attributes, fields)
  );
}

const validPermit = (id) =>
  typeof id === 'string' && /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(id) && id.length <= 64;
const day = (ms) =>
  Number.isSafeInteger(ms) && ms >= Date.UTC(1900, 0, 1) && ms <= Date.now()
    ? new Date(ms).toISOString().slice(0, 10)
    : null;
function validDate(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
const query = (id, issued) => ({
  where: ["PERMITNUMBER='" + id + "' AND ISSUEDATE=DATE '" + issued + "'"],
  outFields: [fields],
  returnGeometry: ['false'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id, issued) {
  if (!single(data, fields)) return false;
  const a = data.features[0].attributes;
  return (
    a.PERMITNUMBER === id &&
    day(a.ISSUEDATE) === issued &&
    a.ISSUEDATE % 86400000 === 0 &&
    validAccount(a.PARCELNUMBER)
  );
}

async function get(tools, q) {
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString: q });
  if (response.status !== 200 || response.json()?.error) throw Error('PERMIT_QUERY_FAILED');
  return response;
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !validDate(from) || !validDate(to) || from > to)
    throw Error('ISSUE_DATES_ONLY');
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  const where = ["ISSUEDATE >= DATE '" + from + "' AND ISSUEDATE < DATE '" + next + "'"];
  const count = (await get(tools, { where, returnCountOnly: ['true'], f: ['json'] })).json()?.count;
  if (!Number.isSafeInteger(count) || count < 0) throw Error('INVALID_COUNT');
  const rows = [],
    seen = new Set();
  const size = 500;
  for (let offset = 0; offset < count; offset += size) {
    const page = (
      await get(tools, {
        where,
        outFields: ['PERMITNUMBER,ISSUEDATE'],
        returnGeometry: ['false'],
        orderByFields: ['ISSUEDATE,PERMITNUMBER,OBJECTID'],
        resultOffset: [String(offset)],
        resultRecordCount: [String(size)],
        f: ['json'],
      })
    ).json();
    if (
      !Array.isArray(page?.features) ||
      page.features.length !== Math.min(size, count - offset) ||
      (offset + size >= count && page.exceededTransferLimit)
    )
      throw Error('INCOMPLETE_LIST');
    for (const item of page.features) {
      const a = item?.attributes,
        id = a?.PERMITNUMBER,
        issued = day(a?.ISSUEDATE);
      if (
        !validPermit(id) ||
        seen.has(id) ||
        !issued ||
        issued < from ||
        issued > to ||
        a.ISSUEDATE % 86400000 !== 0
      )
        throw Error('INVALID_OR_DUPLICATE_PERMIT');
      seen.add(id);
      rows.push({ request_identifier: id, issued });
    }
  }
  return { rows, portal_total: count, listed_count: rows.length, truncated: false, gaps: [] };
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier,
    issued = input?.issued;
  if (
    Object.keys(params ?? {}).length ||
    !exact(input, 'request_identifier,issued') ||
    !validPermit(id) ||
    !validDate(issued)
  )
    throw Error('INVALID_LIST_ROW');
  const response = await get(tools, query(id, issued));
  if (!validResponse(response.json(), id, issued)) throw Error('INVALID_PERMIT_RESPONSE');
  await tools.capture.save(capture, response);
}
