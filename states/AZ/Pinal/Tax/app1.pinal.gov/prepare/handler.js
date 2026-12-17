const url = 'https://app1.pinal.gov/Search/Parcel-Details.aspx';

export async function fetch({ input, tools }) {
  const id = input.parcel_id ?? input.parcel?.parcel_identifier ?? input.request_identifier;
  const apn = String(id ?? '').trim().replace(/-/g, '').toUpperCase();
  if (!/^\d{8}[0-9A-Z]$/.test(apn)) throw Error('Expected a Pinal parcel number');

  const response = await tools.http.get(url + '?parcel_ID=' + apn);
  if (response.status !== 200) throw Error('Pinal Assessor HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  const actual = $('#lblParcelNum').text().trim().replace(/-/g, '').toUpperCase();
  if (actual !== apn) throw Error('Missing or mismatched Pinal parcel');
  await tools.capture.save('parcel-detail', response);
}
