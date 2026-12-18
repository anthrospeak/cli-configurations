function parcelId(input) {
  if (Object.keys(input).length !== 1) throw Error('Supply only a Pasco parcel selector');
  const value = input.parcel_id ?? input.request_identifier;
  if (typeof value !== 'string' || !/^\d{2}-\d{2}-\d{2}-[A-Z\d]{4}-[A-Z\d]{5}-[A-Z\d]{4}$/i.test(value)) {
    throw Error('Expected a dashed Pasco parcel_id or request_identifier');
  }
  return value.toUpperCase();
}

export async function fetch({ input, tools }) {
  const id = parcelId(input);
  const response = await tools.http.get('https://search.pascopa.com/assessment-history.aspx?parcel=' + id);
  if (response.status !== 200) throw Error('Pasco history HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  if ($('#ContentPlaceHolder1_lblParcelID').text().trim() !== id) throw Error('Pasco parcel mismatch');
  await tools.capture.save('history', response);

  const card = await tools.http.get('https://search.pascopa.com/parcel.aspx?parcel=' + id);
  if (card.status !== 200 || tools.cheerio.load(card.text())('#lblParcelID').text().trim() !== id) {
    throw Error('Missing matching Pasco parcel card');
  }
  await tools.capture.save('parcel', card);
}
