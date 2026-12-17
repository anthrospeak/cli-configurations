// A manifest row identifies one parcel secured by one recorded mortgage.
// Repeated instrument numbers are expected for multi-parcel collateral.
function record(row) {
  const parcel = row.parcel_id ?? row.parcel?.parcel_identifier;
  const id = row.instrument_number ?? row.request_identifier;
  if (typeof parcel !== 'string' || !/^\d{6}[A-Z0-9]{9}$/.test(parcel))
    throw Error('Supply the OCPA parcel_id in range-township-section order');
  if (
    typeof id !== 'string' ||
    !/^\d{11}$/.test(id) ||
    !/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/\d{18}\/[\w.-]+\.html?$/i.test(row.url)
  )
    throw Error('Expected an Orange instrument number and an SEC EDGAR HTML exhibit URL');
  return {
    request_identifier: id + '-' + parcel,
    instrument_number: id,
    parcel_id: parcel,
    url: row.url,
  };
}

export function list({ params }) {
  if (!Array.isArray(params.rows))
    throw Error('Provide params.rows with parcel_id, instrument_number and url');
  return params.rows.map(record);
}

export async function fetch({ input, params, tools }) {
  const { instrument_number: id, parcel_id: parcel, url } = record(input);
  const exhibit = await tools.http.request({
    url,
    method: 'GET',
    headers: {
      'User-Agent': params.user_agent || 'Elephant XYZ Property Research contact@elephant.xyz',
    },
  });
  if (exhibit.status !== 200) throw Error('SEC exhibit HTTP ' + exhibit.status);
  const text = tools.cheerio.load(exhibit.text())('body').text().replace(/\s+/g, ' ');
  // The transform checks the original debt clause and collateral against the card.
  const recordings = [
    ...text.matchAll(
      /Records of Orange County, Florida as (?:Instrument No\. |Document #)(\d{11})\b/gi,
    ),
  ];
  if (!recordings.some((m) => m[1] === id)) throw Error('Recording absent from exhibit');
  const card = await tools.http.get(
    'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + parcel,
  );
  if (card.status !== 200) throw Error('OCPA card HTTP ' + card.status);
  const h = tools.cheerio
    .load(card.text())('h1')
    .first()
    .text()
    .match(
      /Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/,
    );
  if (!h || h[3] + h[2] + h[1] + h.slice(4).join('') !== parcel)
    throw Error('OCPA parcel mismatch');
  await tools.capture.save('exhibit-' + id, exhibit);
  await tools.capture.save('property-card', card);
}
