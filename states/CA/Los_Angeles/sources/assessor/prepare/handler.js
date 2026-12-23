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

  // County and Sales History share the parcel detail. Tax uses the annual rolls.
  const ownership = await tools.http.get(api + 'parcel_ownershiphistory?ain=' + ain);
  if (ownership.status !== 200) throw Error('parcel_ownershiphistory HTTP ' + ownership.status);
  const data = ownership.json();
  if (data?.AIN !== ain || !Array.isArray(data.Parcel_OwnershipHistory))
    throw Error('Missing or mismatched assessor history');
  await tools.capture.save('ownership', ownership);
}
