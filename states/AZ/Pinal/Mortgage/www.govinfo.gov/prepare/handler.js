// Public District of Arizona orders sometimes identify the recorded security
// instrument. The transform must confirm the instrument and county in the order.
export async function fetch({ input, tools }) {
  const id = input.document_id;
  const instrument = String(input.instrument_number ?? input.request_identifier ?? '').replace(/^04021:/, '');
  if (!/^\d{4}-\d{6}$/.test(instrument)) throw Error('Expected a Pinal instrument YYYY-NNNNNN');
  const pkg = /^(USCOURTS-azd-\d+_\d{2}-cv-\d+)-\d+$/.exec(id);
  if (!pkg) throw Error('Expected a GovInfo District of Arizona civil order ID');

  const url = 'https://www.govinfo.gov/content/pkg/' + pkg[1] + '/pdf/' + id + '.pdf';
  const response = await tools.http.get(url);
  if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-') {
    throw Error('Expected a court PDF, GovInfo HTTP ' + response.status);
  }
  await tools.capture.save('order-' + instrument, response);
}

// GovInfo indexes orders by case, not by county recorder instrument.
export async function list({ params }) {
  if (!Array.isArray(params.rows)) throw Error('Supply params.rows with document_id and instrument_number');
  return params.rows;
}
