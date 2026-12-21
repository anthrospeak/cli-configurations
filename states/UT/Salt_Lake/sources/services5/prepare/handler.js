// Greater Salt Lake Municipal Services District, Flood Zone Building Permits.
// 0 and 2 are overlapping Cityworks views. 1 is the E360 archive.
const base =
  'https://services5.arcgis.com/vAN1UOB7DAkfLV82/arcgis/rest/services/Flood_Zone_Building_Permits_WFL1/FeatureServer/';
const url = (n) => base + n + '/query';
const cols = (n) => [
  n === 2 ? 'OBJECTID_1' : 'OBJECTID',
  n === 1 ? 'permitNumber' : 'CaseNumber',
  n === 1 ? 'datePermitIssued' : 'DateIssued',
];
const day = 86400000;
// Utah local civil days in this archive follow the US Mountain rules since 2007.
function offset(t, local) {
  const y = new Date(t).getUTCFullYear();
  if (!Number.isSafeInteger(t) || y < 2007 || y > 2099)
    throw Error('Invalid permit date');
  function sunday(m, d, h) {
    const x = Date.UTC(y, m, d, local ? 0 : h);
    return x + ((7 - new Date(x).getUTCDay()) % 7) * day;
  }
  return (t >= sunday(2, 8, 9) && t < sunday(10, 1, 8) ? 6 : 7) * 3600000;
}
function date(t) {
  return new Date(t - offset(t, false)).toISOString().slice(0, 10);
}
function row(n, a) {
  const [k, p, t] = cols(n);
  if (
    !Number.isSafeInteger(a[k]) ||
    a[k] < 1 ||
    typeof a[p] !== 'string' ||
    !(n === 1 ? /^[1-9]\d{5}$/ : /^[A-Z]{3}\d{2}-\d{4}$/).test(a[p])
  )
    throw Error('Missing permit key');
  return {
    request_identifier: String(a[k]),
    layer: String(n),
    permit_number: a[p],
    issue_date: date(a[t]),
  };
}
function selector(input) {
  const n = Number(input?.layer);
  if (
    !input ||
    Array.isArray(input) ||
    !['0', '1', '2'].includes(input.layer) ||
    Object.keys(input).length !== 4 ||
    typeof input.request_identifier !== 'string' ||
    !/^[1-9]\d{0,8}$/.test(input.request_identifier) ||
    typeof input.permit_number !== 'string' ||
    !(n === 1 ? /^[1-9]\d{5}$/ : /^[A-Z]{3}\d{2}-\d{4}$/).test(
      input.permit_number,
    ) ||
    typeof input.issue_date !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(input.issue_date)
  )
    throw Error('Expected unchanged listed permit');
  const [k, p] = cols(n);
  return (
    k +
    '=' +
    input.request_identifier +
    ' AND ' +
    p +
    "='" +
    input.permit_number +
    "'"
  );
}
function query(where, fields) {
  return {
    where: [where],
    outFields: [fields],
    returnGeometry: ['false'],
    f: ['json'],
  };
}
function detail(n, data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Missing or ambiguous permit');
  const a = data.features[0].attributes;
  if (n === 1) {
    if (
      !a.referenceNo ||
      a.referenceNo !== a.permitNumber ||
      !a.siteApn ||
      a.apn !== a.siteApn ||
      !/^\d{2}-\d{2}-\d{3}-\d{3}-\d{4}$/.test(a.siteApn) ||
      !/[1-9]/.test(a.siteApn) ||
      !a.siteAddress ||
      a.siteAddress !== a.address ||
      // A rejected submission may later be approved and issued.
      (a.D_wasRejected === 1 &&
        !(
          a.state === 'Project Complete' &&
          a.isClosed === 1 &&
          a.submittalApproved > 0 &&
          a.submittalApproved <= a.datePermitIssued &&
          a.dateCoOIssued >= a.datePermitIssued
        ))
    )
      throw Error('Conflicting E360 record');
  } else if (
    a.IsIssued !== 1 ||
    a.CaseGroup !== 'Building' ||
    !/^BP-/.test(a.CaseType) ||
    !a.Location ||
    (n === 2 && (a.Case_Number !== a.CaseNumber || a.Location_1 !== a.Location))
  )
    throw Error('Invalid Cityworks building permit');
  return a;
}
async function request(tools, n, where, fields) {
  const r = await tools.http.request({
    method: 'GET',
    url: url(n),
    multiValueQueryString: query(where, fields),
  });
  if (r.status !== 200) throw Error('MSD permit HTTP ' + r.status);
  return r;
}
function boundary(s, add) {
  const t = Date.parse(s);
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    new Date(t).toISOString().slice(0, 10) !== s
  )
    throw Error('Expected calendar day');
  const midnight = t + add * day;
  return new Date(midnight + offset(midnight, true))
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || from > to)
    throw Error('Only an inclusive date range is accepted');
  const start = boundary(from, 0),
    end = boundary(to, 1),
    seen = new Map();
  for (const n of [0, 1, 2]) {
    const keys = cols(n),
      t = keys[2];
    const where =
      t +
      " >= TIMESTAMP '" +
      start +
      "' AND " +
      t +
      " < TIMESTAMP '" +
      end +
      "'" +
      (n === 1 ? '' : " AND CaseGroup='Building' AND IsIssued=1");
    const data = (await request(tools, n, where, keys.join(','))).json();
    if (
      data.error ||
      data.exceededTransferLimit ||
      !Array.isArray(data.features)
    )
      throw Error('Incomplete permit list');
    for (const { attributes: a } of data.features) {
      const key = row(n, a),
        prev = seen.get(key.permit_number);
      if (key.issue_date < from || key.issue_date > to)
        throw Error('Out of range permit');
      if (prev) {
        if (n !== 2 || prev.layer !== '0' || prev.issue_date !== key.issue_date)
          throw Error('Duplicate permit');
        continue;
      }
      seen.set(key.permit_number, key);
    }
  }
  return [...seen.values()].sort(
    (a, b) =>
      a.issue_date.localeCompare(b.issue_date) ||
      a.permit_number.localeCompare(b.permit_number),
  );
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters');
  const where = selector(input),
    n = Number(input.layer);
  const r = await request(tools, n, where, '*'),
    actual = row(n, detail(n, r.json()));
  if (Object.keys(actual).some((k) => input[k] !== actual[k]))
    throw Error('Changed permit row');
  await tools.capture.save('permit', r);
}
