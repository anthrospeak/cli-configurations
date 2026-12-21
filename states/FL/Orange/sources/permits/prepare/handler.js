function permit(rows, id) {
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    !/^[A-Z0-9][A-Z0-9.-]+$/i.test(id) ||
    rows[0]?.permit_number !== id ||
    typeof rows[0].parcel_number !== 'string' ||
    !/^\d{6}[A-Z0-9]{9}$/.test(rows[0].parcel_number)
  )
    throw Error('No unique single-parcel permit');
  const row = rows[0];
  const date = row.issue_permit_date;
  if (
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?$/.test(date) ||
    !Number.isFinite(Date.parse(date + 'Z')) ||
    new Date(date + 'Z').toISOString().slice(0, 10) !== date.slice(0, 10) ||
    typeof row.permit_address !== 'string' ||
    !row.permit_address
  )
    throw Error('Missing or invalid issued permit evidence');
  return row;
}
const endpoint = 'https://data.cityoforlando.net/resource/ryhf-m453.json';
const fields =
  'parcel_number,permit_number,permit_address,issue_permit_date,application_type,application_status,worktype';
const issued =
  "issue_permit_date IS NOT NULL AND permit_number IS NOT NULL AND permit_address IS NOT NULL AND application_type IN ('Building Permit','Demolition Permit','Mechanical Permit','Fire Permit','Electrical','Plumbing','GAS')";

async function search(tools, filter, limit, offset = 0, exact = {}) {
  const response = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: {
      ...exact,
      $select: [fields],
      $where: [filter ? issued + ' AND ' + filter : issued],
      $order: ['issue_permit_date DESC,permit_number DESC,:id'],
      $limit: [String(limit)],
      $offset: [String(offset)],
    },
  });
  if (response.status !== 200) throw Error('Orlando permit query HTTP ' + response.status);
  return response;
}

export async function list({ params, from, to, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters');
  const filter = "issue_permit_date BETWEEN '" + from + "T00:00:00' AND '" + to + "T23:59:59.999'";
  const records = [];
  for (let offset = 0; ; offset += 1000) {
    const rows = (await search(tools, filter, 1000, offset)).json();
    for (const row of rows) {
      // Omit combined/multiple parcel references instead of guessing the parcel.
      if (typeof row.parcel_number !== 'string' || !/^\d{6}[A-Z0-9]{9}$/.test(row.parcel_number))
        continue;
      if (typeof row.permit_number === 'string' && /^[A-Z0-9][A-Z0-9.-]+$/i.test(row.permit_number))
        records.push({ request_identifier: row.permit_number });
    }
    if (rows.length < 1000) return records;
    if (offset >= 9000) throw Error('Narrow date range');
  }
}

export async function fetch({ params, input, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters');
  const id = input.request_identifier;
  if (
    Object.keys(input).length !== 1 ||
    typeof id !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.-]+$/i.test(id)
  )
    throw Error('Use a permit identifier only');
  const response = await search(tools, null, 2, 0, { permit_number: [id] });
  permit(response.json(), id);
  await tools.capture.save('permit', response);
}
