const periods = [
  ['pi9x-tg5x', '2020-01-01', null],
  ['dyxf-7hc4', '2010-01-01', '2020-01-01'],
  ['e67z-kt2n', null, '2010-01-01'],
];

function endpoint(dataset) {
  return 'https://data.lacity.org/resource/' + dataset + '.json';
}

// List parcels with an issued permit in the requested interval. A single
// optional APN restricts the portal search, never supplies a result.
export async function list({ from, to, params = {}, tools }) {
  if (Object.keys(params).some(key => key !== 'apn') ||
      (params.apn !== undefined && !/^\d{10}$/.test(params.apn)))
    throw Error('Expected an optional single APN search filter');
  if (from > to || ![from, to].every(s => /^\d{4}-\d\d-\d\d$/.test(s) && new Date(s).toISOString().startsWith(s)))
    throw Error('Invalid permit issue interval');
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  const ids = new Set();
  for (const [dataset, start, end] of periods) {
    if ((start && next <= start) || (end && from >= end)) continue;
    const where = "issue_date >= '" + from + "T00:00:00' AND issue_date < '" + next +
      "T00:00:00' AND apn IS NOT NULL AND permit_nbr IS NOT NULL AND primary_address IS NOT NULL" +
      (params.apn ? " AND apn = '" + params.apn + "'" : '');
    const result = await tools.http.get(endpoint(dataset) + '?$select=distinct%20apn&$where=' +
      encodeURIComponent(where) + '&$order=apn&$limit=10001');
    if (result.status !== 200) throw Error('LADBS list HTTP ' + result.status);
    const rows = result.json();
    if (!Array.isArray(rows) || rows.length > 10000) throw Error('Narrow the LADBS date range');
    for (const { apn } of rows) {
      if (params.apn && apn !== params.apn) throw Error('LADBS filter mismatch');
      if (typeof apn === 'string' && /^\d{10}$/.test(apn)) ids.add(apn);
    }
  }
  return [...ids].map(request_identifier => ({ request_identifier }));
}

// Each listed parcel retrieves its own issued-permit history across all three archives.
export async function fetch({ input, tools }) {
  const ain = input.request_identifier;
  if (Object.keys(input).length !== 1 || typeof ain !== 'string' || !/^\d{10}$/.test(ain))
    throw Error('Expected a single LADBS parcel identifier');
  let found = false;
  for (const [dataset] of periods) {
    const response = await tools.http.get(endpoint(dataset) + '?apn=' + ain + '&$order=permit_nbr&$limit=10001');
    if (response.status !== 200) throw Error('LADBS permit HTTP ' + response.status);
    const rows = response.json();
    if (!Array.isArray(rows) || rows.some(row => row.apn !== ain)) throw Error('Invalid LADBS response or APN mismatch');
    if (rows.length > 10000) throw Error('Permit response exceeds supported parcel size');
    if (rows.length) {
      await tools.capture.save('permits-' + dataset, response);
      found = true;
    }
  }
  if (!found) throw Error('No LADBS issued permits for this APN');
  const detail = await tools.http.get('https://portal.assessor.lacounty.gov/api/parceldetail?ain=' + ain);
  if (detail.status !== 200 || detail.json().Parcel?.AIN !== ain)
    throw Error('Missing or mismatched assessor parcel, HTTP ' + detail.status);
  await tools.capture.save('detail', detail);
}
