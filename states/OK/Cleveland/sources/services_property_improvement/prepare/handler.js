// City of Norman Single Family Permits 2018, item ce0b4b16556b4543b77b99d0e4702e69.
const url =
  'https://services.arcgis.com/rt1leD4Hj3sLGHNL/arcgis/rest/services/Single_Family_Permits_2018/FeatureServer/0/query';
const day = (d) =>
  typeof d === 'string' && /^2018-\d\d-\d\d$/.test(d) && new Date(d).toISOString().slice(0, 10) === d;
const query = (r) => ({
  where: [
    'FID=' + r.fid + " AND PERMIT_NUM='" + r.permit_number + "' AND ISSUED=DATE '" + r.issue_date + "'",
  ],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
});
function row(a) {
  if (
    !Number.isSafeInteger(a?.FID) ||
    a.FID <= 0 ||
    typeof a.PERMIT_NUM !== 'string' ||
    !/^[0-9]+$/.test(a.PERMIT_NUM) ||
    !Number.isSafeInteger(a.ISSUED) ||
    a.ISSUED % 86400000 !== 0
  )
    throw Error('Invalid issued permit');
  const issue_date = new Date(a.ISSUED).toISOString().slice(0, 10);
  if (!day(issue_date)) throw Error('Permit outside archive');
  return { fid: String(a.FID), permit_number: a.PERMIT_NUM, issue_date };
}
function records(j) {
  if (j.error || j.exceededTransferLimit || !Array.isArray(j.features))
    throw Error('Invalid or incomplete permit response');
  return j.features.map((f) => f.attributes);
}
async function read(tools, multiValueQueryString) {
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString });
  if (response.status !== 200) throw Error('Norman permits HTTP ' + response.status);
  return { response, rows: records(response.json()) };
}
export async function list({ from, to, params, tools, ...other }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(other).length ||
    !day(from) ||
    !day(to) ||
    from > to
  )
    throw Error('Only inclusive 2018 dates are supported');
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  const { rows } = await read(tools, {
    where: ["ISSUED >= DATE '" + from + "' AND ISSUED < DATE '" + end + "'"],
    outFields: ['FID,PERMIT_NUM,ISSUED'],
    returnGeometry: ['false'],
    orderByFields: ['ISSUED,FID'],
    f: ['json'],
  });
  const seen = new Set();
  return rows.map((a) => {
    const r = row(a);
    if (seen.has(r.fid) || r.issue_date < from || r.issue_date > to)
      throw Error('Conflicting date list');
    seen.add(r.fid);
    return r;
  });
}
export async function fetch({ input, params, tools }) {
  const { fid, permit_number, issue_date } = input || {};
  if (
    Object.keys(input || {}).length !== 3 ||
    Object.keys(params || {}).length ||
    typeof fid !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(fid) ||
    typeof permit_number !== 'string' ||
    !/^\d+$/.test(permit_number) ||
    !day(issue_date)
  )
    throw Error('Expected only an unchanged issued permit row');
  const { response, rows } = await read(tools, query(input));
  if (rows.length !== 1 || Object.entries(row(rows[0])).some(([k, v]) => input[k] !== v))
    throw Error('Missing or conflicting permit');
  await tools.capture.save('permit', response);
}
