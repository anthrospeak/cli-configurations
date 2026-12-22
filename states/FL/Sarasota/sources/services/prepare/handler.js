// Published Sarasota rows in Auburn University's multi-county permit layer.
// In_Date is a filing date string (D-Mmm-YY), not an issue or completion date.
const url =
  'https://services.arcgis.com/5UFHFK7ZmWoapZj1/arcgis/rest/services/NewPermits_Post2021_LeeManateeSarasotaCharlotte/FeatureServer/0/query';
const county = 'Sarasota County permits';
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
function check(ok, reason) {
  if (!ok) throw Error(reason);
}
function filed(iso) {
  check(
    typeof iso === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(iso) &&
      Number.isFinite(Date.parse(iso)) &&
      new Date(iso).toISOString().slice(0, 10) === iso,
    'Invalid permit date',
  );
  return (
    Number(iso.slice(8)) +
    '-' +
    months[Number(iso.slice(5, 7)) - 1] +
    '-' +
    iso.slice(2, 4)
  );
}
function key(row) {
  const parts = /^(\d{1,2})-([A-Z][a-z]{2})-(\d\d)$/.exec(row.In_Date);
  check(
    parts &&
      row.layer === county &&
      typeof row.Permit__ === 'string' &&
      /^\d{2} \d{6} \d\d [A-Z0-9]{2}$/.test(row.Permit__) &&
      Number.isSafeInteger(row.FID) &&
      row.FID > 0,
    'Invalid Sarasota permit key',
  );
  const date =
    '20' +
    parts[3] +
    '-' +
    String(months.indexOf(parts[2]) + 1).padStart(2, '0') +
    '-' +
    parts[1].padStart(2, '0');
  check(filed(date) === row.In_Date, 'Invalid permit filing date');
  return {
    request_identifier: row.Permit__,
    feature_id: String(row.FID),
    filing_date: date,
  };
}
function query(where, fields) {
  return {
    where: ["layer='Sarasota County permits' AND " + where],
    outFields: [fields],
    returnGeometry: ['false'],
    f: ['json'],
  };
}
function detail(input) {
  check(
    Object.keys(input ?? {})
      .sort()
      .join() === 'feature_id,filing_date,request_identifier' &&
      typeof input.feature_id === 'string' &&
      /^[1-9]\d*$/.test(input.feature_id) &&
      typeof input.request_identifier === 'string' &&
      /^\d{2} \d{6} \d\d [A-Z0-9]{2}$/.test(input.request_identifier),
    'Expected one unchanged Sarasota permit list row',
  );
  return query(
    'FID=' +
      input.feature_id +
      " AND Permit__='" +
      input.request_identifier +
      "' AND In_Date='" +
      filed(input.filing_date) +
      "'",
    'FID,layer,Permit__,Permit_Num,Record_Num,Permit_Typ,Address,In_Date,Status,Parcel_Num,Work_,OCC',
  );
}
function rows(data) {
  check(
    !data.error && !data.exceededTransferLimit && Array.isArray(data.features),
    'Failed or truncated permit search',
  );
  return data.features.map((f) => f.attributes);
}
function permit(data) {
  const features = rows(data);
  check(features.length === 1, 'Expected one Sarasota permit');
  const r = features[0],
    selector = key(r);
  return { selector };
}
async function get(tools, params) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: params,
  });
  check(response.status === 200, 'Sarasota permit HTTP ' + response.status);
  return response;
}
export async function list({ from, to, tools, params }) {
  check(!Object.keys(params ?? {}).length && from <= to, 'Expected dates only');
  filed(from);
  filed(to);
  const result = [],
    seen = new Set();
  for (
    let day = from;
    day <= to;
    day = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
  ) {
    const response = await get(
      tools,
      query("In_Date='" + filed(day) + "'", 'FID,layer,Permit__,In_Date'),
    );
    for (const row of rows(response.json())) {
      const item = key(row);
      check(
        item.filing_date === day && !seen.has(item.feature_id),
        'Duplicate or out-of-range result',
      );
      seen.add(item.feature_id);
      result.push(item);
    }
  }
  return result;
}
export async function fetch({ input, tools, params }) {
  check(!Object.keys(params ?? {}).length, 'No permit parameters expected');
  const response = await get(tools, detail(input));
  const { selector } = permit(response.json());
  check(
    Object.keys(selector).every((k) => selector[k] === input[k]),
    'Mismatched permit selection',
  );
  await tools.capture.save('permit', response);
}
