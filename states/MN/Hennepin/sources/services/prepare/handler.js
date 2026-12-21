const url =
  'https://services.arcgis.com/afSMGVsC7QlRK1kZ/arcgis/rest/services/CCS_Permits/FeatureServer/0/query';
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid Minneapolis permit date');
  return new Date(ms).toISOString().slice(0, 10);
}
function checkDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(s) || day(Date.parse(s)) !== s)
    throw Error('Expected YYYY-MM-DD');
}
function range(from, to) {
  checkDate(from);
  checkDate(to);
  if (from > to) throw Error('Reversed dates');
  return (
    "issueDate >= DATE '" + from + "' AND issueDate < DATE '" + day(Date.parse(to) + 86400000) + "'"
  );
}
function selection(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,object_id,parcel_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^BLDG[0-9]{4,12}$/.test(row.permit_number) ||
    typeof row.parcel_id !== 'string' ||
    !/^(?!0{13})[0-9]{13}$/.test(row.parcel_id)
  )
    throw Error('Expected Minneapolis permit list row');
  return (
    'OBJECTID=' +
    row.object_id +
    " AND permitNumber='" +
    row.permit_number +
    "' AND APN='" +
    row.parcel_id +
    "' AND " +
    range(row.issued, row.issued)
  );
}
function identify(a) {
  if (!Number.isSafeInteger(a.OBJECTID)) throw Error('Missing source object ID');
  const row = {
    object_id: String(a.OBJECTID),
    permit_number: a.permitNumber,
    parcel_id: a.APN,
    issued: day(a.issueDate),
  };
  selection(row);
  return row;
}
async function query(tools, where, fields) {
  const r = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      orderByFields: ['OBJECTID ASC'],
      f: ['json'],
    },
  });
  if (r.status !== 200) throw Error('CCS permits HTTP ' + r.status);
  const data = r.json();
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Minneapolis permit query. Try a shorter range.');
  return { r, rows: data.features.map((f) => identify(f.attributes)) };
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Issue dates only');
  const { rows } = await query(
    tools,
    range(from, to) + ' AND APN IS NOT NULL AND permitNumber IS NOT NULL',
    'OBJECTID,permitNumber,APN,issueDate',
  );
  if (
    rows.some((x) => x.issued < from || x.issued > to) ||
    new Set(rows.map((x) => x.object_id)).size !== rows.length
  )
    throw Error('Duplicate or out-of-range permits');
  return rows;
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Unchanged permit list row only');
  const where = selection(input);
  const { r, rows } = await query(tools, where, '*');
  if (rows.length !== 1 || selection(rows[0]) !== where)
    throw Error('Permit missing, duplicated or inconsistent');
  await tools.capture.save('permit', r);
}
