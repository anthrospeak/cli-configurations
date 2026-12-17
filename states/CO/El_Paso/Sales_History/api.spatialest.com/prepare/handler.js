function parcelId(input) {
  const id = input.parcel_id ?? input.request_identifier ?? input.parcel?.parcel_identifier;
  if (typeof id !== 'string' || !/^\d{10}$/.test(id))
    throw Error('Expected a ten-digit El Paso schedule number');
  if (
    [input.request_identifier, input.parcel?.parcel_identifier].some(
      (value) => value != null && value !== id,
    )
  ) {
    throw Error('Conflicting parcel identifiers');
  }
  if (input.county && input.county !== 'El Paso') throw Error('Unexpected county');
  return id;
}

function seeds({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map((parcel_id) => ({ parcel_id }));
  if (!Array.isArray(rows) || !rows.length) throw Error('Supply params.rows or params.parcel_ids');
  return rows.map((row) => ({ ...row, request_identifier: parcelId(row) }));
}

async function captureCard({ input, tools }) {
  const id = parcelId(input);
  const base = 'https://property.spatialest.com/co/elpaso/';
  const home = await tools.http.get(base);
  if (home.status !== 200) throw Error('Assessor homepage HTTP ' + home.status);
  const token = tools.cheerio.load(home.text())('meta[name="csrf-token"]').attr('content');
  if (!token) throw Error('Assessor session unavailable');
  const response = await tools.http.request({
    url: base + 'api/v1/recordcard/' + id,
    method: 'GET',
    headers: {
      Referer: base,
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      'X-CSRF-TOKEN': token,
    },
  });
  if (response.status !== 200) throw Error('Assessor record HTTP ' + response.status);
  const card = response.json();
  if (card.id !== id || card.parcel?.header?.par !== id || !card.active)
    throw Error('Inactive or mismatched parcel');
  await tools.capture.save('card', response);
}

function sales(table, id) {
  const columns = ['Sale Date', 'Sale Price', 'Sale Type', 'Reception'].map((k) =>
    table.headers.indexOf(k),
  );
  if (columns.some((i) => i < 0)) throw Error('Unexpected sales columns');
  return table.body
    .map((item) => {
      if (item.subdata.find((c) => c.title === 'Schedule No')?.value !== id)
        throw Error('Sale parcel mismatch');
      const [date, amount, type, reception] = columns.map((i) => item.row[i]);
      const parts = date?.match(/^(\d\d)\/(\d\d)\/(\d{4})$/);
      if (!parts) throw Error('Missing sale date');
      const key = /^\d+$/.test(String(reception))
        ? String(reception)
        : 'date-' + parts[3] + parts[1] + parts[2];
      return { date: parts[3] + '-' + parts[1] + '-' + parts[2], amount, type, key };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key));
}

async function history(id, tools) {
  const response = await tools.http.get('https://api.spatialest.com/v1/co/elpaso/sales-history/' + id);
  if (response.status !== 200) throw Error('Sales HTTP ' + response.status);
  const table = response.json().payload?.table;
  if (!Array.isArray(table?.body)) throw Error('Missing sales table');
  return { response, rows: sales(table, id) };
}

// Each Sales_History group permits one property-to-sale link.
export async function list({ params, tools, from, to }) {
  const out = [];
  for (const seed of seeds({ params })) {
    const { rows } = await history(parcelId(seed), tools);
    for (const row of rows) {
      if (row.date >= from && row.date <= to) out.push({ ...seed, sale_key: row.key });
    }
  }
  return out;
}

export async function fetch({ input, tools }) {
  const id = parcelId(input);
  const { response, rows } = await history(id, tools);
  const key = input.sale_key ?? rows[0]?.key;
  if (rows.filter((row) => row.key === key).length !== 1)
    throw Error('Missing or ambiguous sale reception');
  await tools.capture.save('sales-' + key, response);
  await captureCard({ input, tools });
}
