const url =
  'https://services.arcgis.com/ePKBjXrBZ2vEEgWd/arcgis/rest/services/Construction_Permits/FeatureServer/0/query';
const day = (d) =>
  typeof d === 'string' &&
  /^(?:19|20)\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
function listed(row) {
  if (
    typeof row.PermitID !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.PermitID) ||
    typeof row.PermitNum !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.-]{2,50}$/i.test(row.PermitNum) ||
    !day(row.IssuedDate)
  )
    throw Error('Invalid permit identity or date');
  return { request_identifier: row.PermitID, permit_number: row.PermitNum, issued: row.IssuedDate };
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit response');
  return data.features.map((f) => f.attributes);
}
function clause(r) {
  return (
    "PermitID='" +
    r.request_identifier +
    "' AND PermitNum='" +
    r.permit_number +
    "' AND IssuedDate='" +
    r.issued +
    "'"
  );
}

async function query(tools, where, outFields) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [outFields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Construction permits HTTP ' + response.status);
  return { response, rows: features(response.json()) };
}
export async function list({ tools, from, to, params = {} }) {
  if (Object.keys(params).length || !day(from) || !day(to) || from > to)
    throw Error('Expected only an inclusive issue date range');
  const output = [],
    ids = new Set();
  for (
    let date = from;
    date <= to;
    date = new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10)
  ) {
    const { rows } = await query(
      tools,
      "IssuedDate='" + date + "'",
      'PermitID,PermitNum,IssuedDate',
    );
    for (const row of rows) {
      const item = listed(row);
      if (item.issued !== date || ids.has(item.request_identifier))
        throw Error('Permit date conflict or duplicate GUID');
      ids.add(item.request_identifier);
      output.push(item);
    }
  }
  return output.sort(
    (a, b) =>
      a.issued.localeCompare(b.issued) || a.request_identifier.localeCompare(b.request_identifier),
  );
}
export async function fetch({ tools, input, params = {} }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(params).length ||
    Object.keys(input).sort().join() !== 'issued,permit_number,request_identifier'
  )
    throw Error('Expected an unchanged permit list row');
  listed({
    PermitID: input.request_identifier,
    PermitNum: input.permit_number,
    IssuedDate: input.issued,
  });
  const { response, rows } = await query(tools, clause(input), '*');
  if (rows.length !== 1 || clause(listed(rows[0])) !== clause(input))
    throw Error('Permit record missing or inconsistent');
  await tools.capture.save('permit', response);
}
