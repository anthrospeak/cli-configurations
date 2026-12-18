const periods = [
  ['pi9x-tg5x', '2020-01-01', null],
  ['dyxf-7hc4', '2010-01-01', '2020-01-01'],
  ['e67z-kt2n', null, '2010-01-01'],
];

function endpoint(dataset) {
  return 'https://data.lacity.org/resource/' + dataset + '.json';
}

// Date-only list of issued LADBS permits. A permit, not a parcel, selects the record.
export async function list({ from, to, params = {}, tools }) {
  if (Object.keys(params).length) throw Error('Only issue dates are supported');
  if (from > to || ![from, to].every(s => /^\d{4}-\d\d-\d\d$/.test(s) && new Date(s).toISOString().startsWith(s)))
    throw Error('Invalid permit issue interval');
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  const permits = new Map();
  for (const [dataset, start, end] of periods) {
    if ((start && next <= start) || (end && from >= end)) continue;
    const where = "issue_date >= '" + from + "T00:00:00' AND issue_date < '" + next +
      "T00:00:00' AND permit_nbr IS NOT NULL AND primary_address IS NOT NULL";
    const result = await tools.http.get(endpoint(dataset) + '?$select=permit_nbr,issue_date&$where=' +
      encodeURIComponent(where) + '&$order=permit_nbr&$limit=10001');
    if (result.status !== 200) throw Error('LADBS list HTTP ' + result.status);
    const rows = result.json();
    if (!Array.isArray(rows) || rows.length > 10000) throw Error('Narrow the LADBS date range');
    for (const row of rows) {
      const number = row.permit_nbr;
      const issued = row.issue_date?.slice(0, 10);
      if (!/^\d{5}-\d{5}-\d{5}$/.test(number) || !issued || issued < from || issued > to)
        throw Error('Invalid LADBS permit listing');
      if (permits.has(number)) throw Error('Ambiguous LADBS permit listing');
      permits.set(number, { request_identifier: number, dataset, issue_date: issued });
    }
  }
  return [...permits.values()];
}

export async function fetch({ input, params = {}, tools }) {
  const { request_identifier: number, dataset, issue_date } = input;
  if (Object.keys(params).length || Object.keys(input).sort().join() !== 'dataset,issue_date,request_identifier' ||
      !periods.some(([id]) => id === dataset) || !/^\d{5}-\d{5}-\d{5}$/.test(number) ||
      !/^\d{4}-\d\d-\d\d$/.test(issue_date)) throw Error('Expected an unchanged LADBS list row');
  const response = await tools.http.get(endpoint(dataset) + '?permit_nbr=' + number);
  if (response.status !== 200) throw Error('LADBS permit HTTP ' + response.status);
  const rows = response.json();
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0].permit_nbr !== number ||
      rows[0].issue_date?.slice(0, 10) !== issue_date) throw Error('Invalid or ambiguous LADBS permit');
  await tools.capture.save('permit-' + dataset, response);
}
