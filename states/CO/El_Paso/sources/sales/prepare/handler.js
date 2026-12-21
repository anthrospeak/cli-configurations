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
  const response = await tools.http.get('https://api.spatialest.com/v1/co/elpaso/sales-history/' + id);
  if (response.status !== 200) throw Error('Sales HTTP ' + response.status);
  const data = response.json();
  if (data.error || !Array.isArray(data.payload?.table?.body)) throw Error('Missing sales table');
  // Keep an empty response as evidence for the offline transform.
  await tools.capture.save('sales', response);
}
