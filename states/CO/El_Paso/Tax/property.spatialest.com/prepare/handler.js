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

// Parcel snapshots are driven by the caller's seed set, independent of date range.
export function list({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map((parcel_id) => ({ parcel_id }));
  if (!Array.isArray(rows) || !rows.length) throw Error('Supply params.rows or params.parcel_ids');
  return rows.map((row) => ({ ...row, request_identifier: parcelId(row) }));
}

export async function fetch({ input, tools }) {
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
