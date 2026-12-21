const endpoint = 'https://web.bcpa.net/bcpaclient/api/v1/PropertySearch/PropertyInfo';

async function acquireParcel({ input, tools, params }) {
  const id = input?.parcel_id;
  if (
    Object.keys(params ?? {}).length !== 0 ||
    typeof id !== 'string' ||
    !/^\d{6}[A-Z0-9]{2}\d{4}$/.test(id) ||
    Object.keys(input).join() !== 'parcel_id'
  )
    throw Error('Expected only parcel_id as a 12-character Broward folio');
  const year = String(new Date().getUTCFullYear());
  const reply = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: { folioNumber: [id], taxYear: [year], move: [''], use: [''] },
  });
  if (reply.status !== 200) throw Error('BCPA HTTP ' + reply.status);
  const data = reply.json();
  const p = data?.parcelDetails;
  if (
    p?.folioNumber !== id ||
    !p.legal?.trim() ||
    !p.situsAddress1?.trim() ||
    !p.situsCity?.trim() ||
    !p.situsZipCode?.trim() ||
    data.millageRate?.length !== 1 ||
    String(data.millageRate[0].year) !== year
  )
    throw Error('Missing or mismatched Broward assessment or situs');
  await tools.capture.save('card', reply);
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
