function parcelId(input) {
  const keys = Object.keys(input);
  if (keys.length !== 1 || !['parcel_id', 'request_identifier', 'parcel'].includes(keys[0]) ||
      (keys[0] === 'parcel' && Object.keys(input.parcel ?? {}).join() !== 'parcel_identifier'))
    throw Error('Expected only one direct parcel selector');
  const id = input.parcel_id ?? input.request_identifier ?? input.parcel?.parcel_identifier;
  if (typeof id !== 'string' || !/^\d{10}$/.test(id))
    throw Error('Expected a ten-digit El Paso schedule number');
  return id;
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
  if (card.id !== id || card.parcel?.header?.par !== id || card.active !== true ||
      card.parcel?.sections?.[0]?.[0]?.[0]?.id !== id)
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
      const schedules = item.subdata.filter(c => c.title === 'Schedule No');
      if (schedules.length !== 1 || schedules[0].value !== id)
        throw Error('Sale parcel mismatch');
      const [date, amount, type, reception] = columns.map((i) => item.row[i]);
      const detail = item.subdata.find((c) => c.title === 'Reception')?.value;
      if (/^\d+$/.test(String(detail)) && String(detail) !== String(reception))
        throw Error('Conflicting reception numbers');
      const parts = date?.match(/^(\d\d)\/(\d\d)\/(\d{4})$/);
      if (!parts) throw Error('Missing sale date');
      const iso = parts[3] + '-' + parts[1] + '-' + parts[2];
      if (new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) !== iso)
        throw Error('Invalid sale date');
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

export async function fetch({ input, tools }) {
  const id = parcelId(input);
  const { response, rows } = await history(id, tools);
  const key = rows[0]?.key;
  if (rows.filter((row) => row.key === key).length !== 1)
    throw Error('Missing or ambiguous sale reception');
  await tools.capture.save('sales-' + key, response);
  await captureCard({ input, tools });
}
