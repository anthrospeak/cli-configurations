function parcelId($) {
  const heading = $('h1');
  const parts = heading
    .text()
    .trim()
    .match(
      /^Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i,
    );
  if (heading.length !== 1 || !parts) throw Error('Missing unique OCPA property heading');
  const id = parts[3] + parts[2] + parts[1] + parts.slice(4).join('');
  return id;
}

function parcel(row) {
  if (Object.keys(row).length !== 1 || (row.parcel && Object.keys(row.parcel).length !== 1))
    throw Error('Supply only the parcel selector');
  const id = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier;
  if (typeof id !== 'string' || !/^\d{6}[A-Z0-9]{9}$/.test(id))
    throw Error('Invalid OCPA parcel identifier');
  return id;
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters');
  const id = parcel(input);
  const response = await tools.http.get(
    'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + id,
  );
  if (response.status !== 200) throw Error('OCPA card HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  if (parcelId($) !== id) throw Error('OCPA returned a different parcel');

  await tools.capture.save('property-card', response);
}
