// GovInfo identifies orders by document ID. A case search is not a
// recorder index and supplies no property or instrument evidence.
export async function fetch({ input, tools }) {
  const id = input.document_id;
  const pkg = typeof id === 'string' && /^(USCOURTS-azd-\d+_\d{2}-cv-\d+)-\d+$/.exec(id);
  if (!pkg || Object.keys(input).length !== 1) throw Error('Expected only a GovInfo District of Arizona civil order document_id');
  const url = 'https://www.govinfo.gov/content/pkg/' + pkg[1] + '/pdf/' + id + '.pdf';
  const response = await tools.http.get(url);
  if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-') {
    throw Error('Expected a court PDF, GovInfo HTTP ' + response.status);
  }
  await tools.capture.save('order', response);
}
