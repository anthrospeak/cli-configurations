function identifier(row) {
  const ain = String(row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier ?? '').replace(/-/g, '');
  if (!/^\d{10}$/.test(ain)) throw Error('Expected a ten-digit Los Angeles County AIN');
  return ain;
}

// A parcel lookup uses the supplied seed set, independent of the date window.
export function list({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map(parcel_id => ({ parcel_id }));
  if (!Array.isArray(rows)) throw Error('Supply params.rows or params.parcel_ids');
  return rows.map(row => ({ request_identifier: identifier(row) }));
}

// LADBS issued permits cover the City of Los Angeles only.
// The assessor supplies the same parcel situs as the County data group.
async function captureSitus(ain, tools) {
  const detail = await tools.http.get('https://portal.assessor.lacounty.gov/api/parceldetail?ain=' + ain);
  if (detail.status !== 200 || detail.json().Parcel?.AIN !== ain)
    throw Error('Missing or mismatched assessor parcel');
  await tools.capture.save('detail', detail);
}

export async function fetch({ input, tools }) {
  const ain = identifier(input);
  // LADBS partitions issued permits by issue date. The latest usable permit
  // must come from the first matching period (2020+, 2010–2019, pre-2010).
  for (const dataset of ['pi9x-tg5x', 'dyxf-7hc4', 'e67z-kt2n']) {
    const url = 'https://data.lacity.org/resource/' + dataset + '.json?apn=' + ain +
      '&$order=permit_nbr&$limit=10001';
    const response = await tools.http.get(url);
    if (response.status !== 200) throw Error('LADBS HTTP ' + response.status);
    const rows = response.json();
    if (!Array.isArray(rows) || rows.some(row => row.apn !== ain))
      throw Error('Invalid LADBS response or APN mismatch');
    if (rows.length > 10000) throw Error('Permit response exceeds supported parcel size');
    if (rows.some(row => row.permit_nbr && row.issue_date && row.primary_address)) {
      await captureSitus(ain, tools);
      await tools.capture.save('permits', response);
      return;
    }
  }
  throw Error('No matching LADBS issued permits with an address');
}
