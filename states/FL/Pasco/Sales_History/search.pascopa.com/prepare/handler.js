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
  const response = await tools.http.get('https://search.pascopa.com/parcel.aspx?parcel=' + id);
  if (response.status !== 200) throw Error('Pasco parcel HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  if ($('#lblParcelID').text().trim() !== id) throw Error('Pasco parcel mismatch');
  await tools.capture.save('parcel', response);

  // One property_has_sales_history edge per group. Select the latest priced
  // transfer by default, or a particular instrument named by the caller.
  for (const row of $('#tblSaleLines tbody tr').toArray()) {
    const cells = $(row).children('td');
    const amount = cells.last().text().trim().replace(/[$,]/g, '');
    const href = cells.first().find('a').attr('href') || '';
    const number = /[?&]instrument=(\d+)/.exec(href)?.[1];
    if (!number || !/^\d+(?:\.\d+)?$/.test(amount) || Number(amount) <= 0) continue;
    if (input.instrument_number && input.instrument_number !== number) continue;
    const detail = await tools.http.get('https://app.pascoclerk.com/appdot-public-sup-svcs-results-or-instr-detail-v2.asp?tbqs=' + number);
    if (detail.status !== 200) throw Error('Pasco Clerk deed HTTP ' + detail.status);
    const clerk = tools.cheerio.load(detail.text());
    const fields = {};
    clerk('#orInstrumentDetails tr').each((_, tr) => {
      fields[clerk(tr).children('th').text().trim()] = clerk(tr).children('td').text().trim();
    });
    if (fields.Instrument !== number || fields.Document !== 'DEED / PROPERTY TRANSFER') {
      throw Error('Clerk instrument is not a matching recorded transfer');
    }
    await tools.capture.save('deed', detail);
    return;
  }
  throw Error('No indexed priced deed found for this parcel');
}
