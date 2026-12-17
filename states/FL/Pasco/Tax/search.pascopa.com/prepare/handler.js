// Parcel workflows enumerate supplied seed rows. The date window does not filter parcels.
function parcelId(input) {
  const value = input.parcel_id ?? input.parcel?.parcel_identifier ?? input.request_identifier;
  if (typeof value !== 'string' || !/^\d{2}-\d{2}-\d{2}-[A-Z\d]{4}-[A-Z\d]{5}-[A-Z\d]{4}$/i.test(value)) {
    throw Error('Expected a dashed Pasco parcel_id or request_identifier');
  }
  return value.toUpperCase();
}

export async function list({ params }) {
  const rows = params?.rows ?? params?.parcel_ids;
  if (!Array.isArray(rows) || !rows.length) throw Error('Supply params.rows or params.parcel_ids');
  return rows.map(row => ({ request_identifier: parcelId(typeof row === 'string' ? { parcel_id: row } : row) }));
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
