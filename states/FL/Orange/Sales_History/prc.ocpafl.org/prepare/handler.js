function parcel(row) {
  const id = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier;
  if (typeof id !== 'string' || !/^\d{6}[A-Z0-9]{9}$/.test(id))
    throw Error('Expected the 15-character OCPA parcel ID in range-township-section order');
  return id;
}
// The OCPA card lists the section first. The GIS key starts with range.
function cardId($) {
  const parts = $('h1')
    .first()
    .text()
    .match(/Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i);
  if (!parts) throw Error('Missing OCPA property record heading');
  return parts[3] + parts[2] + parts[1] + parts.slice(4).join('');
}

// The group permits one property_has_sales_history relationship. Each listed
// transfer becomes its own group. A parcel-only fetch returns the latest sale.
async function card(id, tools) {
  const url = 'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + id;
  const response = await tools.http.get(url);
  if (response.status !== 200) throw Error('OCPA card HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  if (cardId($) !== id) throw Error('OCPA returned a different parcel');
  const sales = [];
  $('#SalesGrid tr.DataRow, #SalesGrid tr.alt').each((index, el) => {
    const cells = $(el).find('td');
    const date = cells
      .eq(0)
      .text()
      .trim()
      .match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!date) throw Error('Unsupported OCPA sale date');
    sales.push({
      request_identifier: id,
      sale_index: index,
      sale_date: [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-'),
      instrument: cells.eq(2).text().trim(),
      book_page: cells.eq(3).text().trim(),
    });
  });
  return { response, sales };
}

export async function list({ params, from, to, tools }) {
  const rows = params.rows ?? params.parcel_ids?.map((parcel_id) => ({ parcel_id }));
  if (!Array.isArray(rows)) throw Error('Provide params.rows or params.parcel_ids');
  const results = [];
  for (const row of rows) {
    const { sales } = await card(parcel(row), tools);
    results.push(...sales.filter((r) => r.sale_date >= from && r.sale_date <= to));
  }
  return results;
}

export async function fetch({ input, tools }) {
  const { response, sales } = await card(parcel(input), tools);
  const sale =
    input.sale_index == null
      ? sales.sort((a, b) => (a.sale_date > b.sale_date ? -1 : a.sale_date < b.sale_date ? 1 : 0))[0]
      : sales[input.sale_index];
  if (
    !sale ||
    (input.sale_index != null &&
      (input.sale_date !== sale.sale_date ||
        input.instrument !== sale.instrument ||
        input.book_page !== sale.book_page))
  )
    throw Error('Sale missing or the OCPA record changed since listing');
  await tools.capture.save('property-card-sale-' + sale.sale_index, response);
}
