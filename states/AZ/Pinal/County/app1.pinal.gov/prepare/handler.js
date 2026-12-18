const url = 'https://app1.pinal.gov/Search/Parcel-Details.aspx';

export async function fetch({ input, tools }) {
  // Accept exactly one direct selector, including the CLI parcel envelope.
  const value = input.parcel_id ?? input.request_identifier ?? input.parcel?.parcel_identifier;
  if (Object.keys(input).length !== 1 ||
      (input.parcel && Object.keys(input.parcel).length !== 1) ||
      typeof value !== 'string' || !/^(?:\d{8}|\d{3}-\d{2}-\d{3})[0-9A-Z]$/i.test(value)) {
    throw Error('Expected a single Pinal parcel number');
  }
  const apn = value.replace(/-/g, '').toUpperCase();
  const response = await tools.http.get(url + '?parcel_ID=' + apn);
  if (response.status !== 200) throw Error('Pinal Assessor HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  const number = $('[id="lblParcelNum"]');
  if (number.length !== 1 || number.text().trim().replace(/-/g, '').toUpperCase() !== apn ||
      $('form#form1').attr('action') !== './Parcel-Details.aspx?parcel_ID=' + apn) {
    throw Error('Missing or mismatched Pinal parcel');
  }
  await tools.capture.save('parcel-detail', response);
}
