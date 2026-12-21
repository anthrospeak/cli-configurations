function parcelId(input) {
  if (Object.keys(input).length !== 1) throw Error('Supply only a Pasco parcel selector');
  const value = input.parcel_id ?? input.request_identifier;
  if (typeof value !== 'string' || !/^\d{2}-\d{2}-\d{2}-[A-Z\d]{4}-[A-Z\d]{5}-[A-Z\d]{4}$/i.test(value)) {
    throw Error('Expected a dashed Pasco parcel_id or request_identifier');
  }
  return value.toUpperCase();
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Only the Pasco parcel selector is supported');
  const id = parcelId(input);
  const response = await tools.http.get('https://search.pascopa.com/parcel.aspx?parcel=' + id);
  if (response.status !== 200) throw Error('Pasco parcel HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  if ($('#lblParcelID').text().trim() !== id) throw Error('Pasco parcel mismatch');
  await tools.capture.save('parcel', response);
  // The main parcel card truncates long legal descriptions.
  const link = $('#lnkLegalDesc').attr('href');
  if (link) {
    if (!/^parcel-legal\.aspx\?parcel=[A-Z0-9]+$/i.test(link)) throw Error('Unexpected legal description link');
    const legal = await tools.http.get('https://search.pascopa.com/' + link);
    if (legal.status !== 200) throw Error('Pasco legal HTTP ' + legal.status);
    const details = tools.cheerio.load(legal.text());
    if (details('#ContentPlaceHolder1_prettyParcel').text().trim() !== id) throw Error('Legal parcel mismatch');
    await tools.capture.save('legal', legal);
  }

  const history = await tools.http.get('https://search.pascopa.com/assessment-history.aspx?parcel=' + id);
  if (history.status !== 200) throw Error('Pasco history HTTP ' + history.status);
  const historyPage = tools.cheerio.load(history.text());
  if (historyPage('#ContentPlaceHolder1_lblParcelID').text().trim() !== id) throw Error('Pasco parcel mismatch');
  await tools.capture.save('history', history);
}
