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
  if (card.id !== id || card.parcel?.header?.par !== id || card.active !== true ||
      card.parcel?.sections?.[0]?.[0]?.[0]?.id !== id)
    throw Error('Inactive or mismatched parcel');
  await tools.capture.save('card', response);
}
