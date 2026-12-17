function parcel(row) {
  const id = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier;
  if (typeof id !== 'string' || !/^\d{6}[A-Z0-9]{9}$/.test(id))
    throw Error('Expected the 15-character OCPA parcel ID in range-township-section order');
  return id;
}

// The lexicon has one property_improvement_has_address per group.
// List one record per issued permit; parcel-only fetch selects the latest.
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

export async function list({ from, to, tools }) {
  const filter = "issue_permit_date BETWEEN '" + from + "T00:00:00' AND '" + to + "T23:59:59.999'";
  const records = [];
  for (let offset = 0; ; offset += 1000) {
    const rows = (await search(tools, filter, 1000, offset)).json();
    for (const row of rows) {
      // Omit combined/multiple parcel references instead of guessing the parcel.
      if (!/^\d{6}[A-Z0-9]{9}$/.test(row.parcel_number)) continue;
      records.push({ request_identifier: row.parcel_number, permit_number: row.permit_number });
    }
    if (rows.length < 1000) return records;
  }
}

export async function fetch({ input, tools }) {
  const id = parcel(input);
  const exact = { parcel_number: [id] };
  if (input.permit_number != null) {
    if (!/^[A-Za-z0-9._ -]+$/.test(input.permit_number)) throw Error('Invalid permit number');
    exact.permit_number = [input.permit_number];
  }
  const response = await search(tools, null, 1, 0, exact);
  const [row] = response.json();
  if (row?.parcel_number !== id || (input.permit_number && input.permit_number !== row.permit_number))
    throw Error('No matching issued City of Orlando permit');
  await tools.capture.save('permit', response);
}
