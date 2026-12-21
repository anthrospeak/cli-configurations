// Louisville Metro Active Construction Permits. ObjectId can change on refresh.
// The publisher identifies permits by PERMIT_NUMBER.
const url =
  'https://services1.arcgis.com/79kfd2K6fskCAkyg/arcgis/rest/services/active_construction_permits/FeatureServer/0/query';
function date(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value ||
    value < '1901-01-01'
  )
    throw Error('Invalid calendar date');
  return value;
}
function row(a) {
  if (
    typeof a?.PERMIT_NUMBER !== 'string' ||
    !/^(?=.*\d)[A-Z0-9][A-Z0-9-]{2,48}$/.test(a.PERMIT_NUMBER) ||
    !Number.isSafeInteger(a.ISSUE_DATE)
  )
    throw Error('Invalid issued permit');
  // Local midnight falls on the same UTC date in Kentucky.
  return {
    permit_number: a.PERMIT_NUMBER,
    issue_date: date(new Date(a.ISSUE_DATE).toISOString().slice(0, 10)),
  };
}
const tomorrow = (d) =>
  new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10);
function windowFor(d) {
  return (
    "ISSUE_DATE >= TIMESTAMP '" +
    d +
    " 00:00:00' AND ISSUE_DATE < TIMESTAMP '" +
    tomorrow(d) +
    " 00:00:00'"
  );
}
function request(id, day) {
  return {
    f: ['json'],
    where: ["PERMIT_NUMBER='" + id + "' AND " + windowFor(day)],
    outFields: ['*'],
    returnGeometry: ['false'],
  };
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit response');
  return data.features.map((x) => x.attributes);
}
async function query(tools, params) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: params,
  });
  if (response.status !== 200)
    throw Error('Louisville permits HTTP ' + response.status);
  return { response, records: features(response.json()) };
}
export async function list({ from, to, tools, params }) {
  if (Object.keys(params ?? {}).length || date(from) > date(to))
    throw Error('Expected dates only, in order');
  const rows = [],
    seen = new Set();
  for (let d = from; d <= to; d = tomorrow(d)) {
    const { records } = await query(tools, {
      f: ['json'],
      where: [windowFor(d)],
      outFields: ['PERMIT_NUMBER,ISSUE_DATE,PERMIT_TYPE,PERMIT_STATUS'],
      orderByFields: ['PERMIT_NUMBER ASC'],
      returnGeometry: ['false'],
    });
    for (const a of records) {
      if (a.PERMIT_TYPE === 'Tax Moratorium') continue;
      const entry = row(a);
      if (
        a.PERMIT_STATUS !== 'Issued' ||
        entry.issue_date !== d ||
        seen.has(entry.permit_number)
      )
        throw Error('Unexpected issue date, status or duplicate permit');
      seen.add(entry.permit_number);
      rows.push(entry);
    }
  }
  return { rows, portalTotal: rows.length };
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(params ?? {}).length ||
    Object.keys(input).sort().join() !== 'issue_date,permit_number' ||
    typeof input.permit_number !== 'string' ||
    !/^(?=.*\d)[A-Z0-9][A-Z0-9-]{2,48}$/.test(input.permit_number)
  )
    throw Error('Expected a Louisville permit list row');
  date(input.issue_date);
  const { response, records } = await query(
    tools,
    request(input.permit_number, input.issue_date),
  );
  if (
    records.length !== 1 ||
    records[0].PERMIT_NUMBER !== input.permit_number ||
    row(records[0]).issue_date !== input.issue_date ||
    records[0].PERMIT_STATUS !== 'Issued' ||
    records[0].PERMIT_TYPE === 'Tax Moratorium'
  )
    throw Error('Changed or missing permit');
  await tools.capture.save('permit', response);
}
