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

export async function fetch({ input, tools }) {
  const ain = identifier(input);
  const api = 'https://portal.assessor.lacounty.gov/api/';
  const detail = await tools.http.get(api + 'parceldetail?ain=' + ain);
  if (detail.status !== 200 || detail.json().Parcel?.AIN !== ain)
    throw Error('Missing or mismatched assessor parcel');
  await tools.capture.save('detail', detail);
  const history = await tools.http.get(api + 'parcel_assessmenthistory?ain=' + ain);
  if (history.status !== 200) throw Error('History HTTP ' + history.status);
  const data = history.json();
  if (data.AIN !== ain || !Array.isArray(data.Parcel_AssessmentHistory) || !data.Parcel_AssessmentHistory.length)
    throw Error('Missing or mismatched assessor history');
  await tools.capture.save('history', history);
}
