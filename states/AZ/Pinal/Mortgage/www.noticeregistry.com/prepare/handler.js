// Seeded lookups of the reproduced public notice. Publication dates do not
// define a range of deed recordings, and a notice can be published repeatedly.
export async function list({ params }) {
  if (!Array.isArray(params.rows)) throw Error('Supply params.rows with notice_slug, parcel_id and instrument_number or request_identifier');
  return params.rows;
}

export async function fetch({ input, tools }) {
  const slug = input.notice_slug;
  const instrument = String(input.instrument_number ?? input.request_identifier ?? '').replace(/^04021:/, '');
  const apn = String(input.parcel_id ?? input.parcel?.parcel_identifier ?? '').replace(/-/g, '').toLowerCase();
  if (!/^foreclosure-(?:[a-z0-9]+-)*\d+$/.test(slug)) throw Error('Expected an Arizona foreclosure notice slug');
  if (!/^\d{4}-\d{6}$/.test(instrument)) throw Error('Expected a Pinal instrument YYYY-NNNNNN');
  if (!/^\d{8}[a-z0-9]$/.test(apn)) throw Error('Expected a Pinal parcel number');

  const url = 'https://www.noticeregistry.com/arizona/notice/' + slug;
  const response = await tools.http.get(url);
  if (response.status !== 200) throw Error('NoticeRegistry HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  if ($('link[rel="canonical"]').attr('href') !== url || $('blockquote pre').length !== 1) {
    throw Error('Missing or misdirected public notice');
  }
  await tools.capture.save('notice-' + instrument + '-' + apn, response);
}
