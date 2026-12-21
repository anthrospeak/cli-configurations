function identifier(row) {
  const keys = Object.keys(row);
  const id = keys[0] === 'parcel' ? row.parcel?.parcel_identifier : row[keys[0]];
  if (keys.length !== 1 || !['request_identifier', 'parcel_id', 'parcel'].includes(keys[0]) ||
      (keys[0] === 'parcel' && Object.keys(row.parcel ?? {}).length !== 1) ||
      typeof id !== 'string' || !/^(?:\d{10}|\d{4}-\d{3}-\d{3})$/.test(id))
    throw Error('Expected a single ten-digit Los Angeles County AIN selector');
  return id.replace(/-/g, '');
}

export async function fetch({ input, tools }) {
  const ain = identifier(input);
  const api = 'https://portal.assessor.lacounty.gov/api/';
  const detail = await tools.http.get(api + 'parceldetail?ain=' + ain);
  if (detail.status !== 200 || detail.json()?.Parcel?.AIN !== ain)
    throw Error('Missing or mismatched assessor parcel');
  await tools.capture.save('detail', detail);

  // A verified empty history is evidence for the corresponding transform.
  for (const [name, endpoint, field] of [
    ['assessment_history', 'parcel_assessmenthistory', 'Parcel_AssessmentHistory'],
    ['ownership_history', 'parcel_ownershiphistory', 'Parcel_OwnershipHistory'],
  ]) {
    const response = await tools.http.get(api + endpoint + '?ain=' + ain);
    if (response.status !== 200) throw Error(endpoint + ' HTTP ' + response.status);
    const data = response.json();
    if (data?.AIN !== ain || !Array.isArray(data[field]))
      throw Error('Missing or mismatched assessor history');
    await tools.capture.save(name, response);
  }
}
