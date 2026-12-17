// A publication slug selects one reproduced notice. Neither a recording
// number nor an assessor parcel is part of the lookup.
export async function fetch({ input, tools }) {
  const slug = input.notice_slug;
  if (Object.keys(input).length !== 1 || typeof slug !== 'string' || !/^foreclosure-(?:[a-z0-9]+-)*\d+$/.test(slug)) {
    throw Error('Expected only an Arizona foreclosure notice_slug');
  }
  const url = 'https://www.noticeregistry.com/arizona/notice/' + slug;
  const response = await tools.http.get(url);
  if (response.status !== 200) throw Error('NoticeRegistry HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  if ($('link[rel="canonical"]').length !== 1 || $('link[rel="canonical"]').attr('href') !== url || $('blockquote pre').length !== 1) {
    throw Error('Missing or misdirected public notice');
  }
  await tools.capture.save('notice', response);

  // Some publishers append a digit to the nine-character parcel. A prefix
  // alone is only a lookup candidate. Capture the county detail independently
  // so transform can verify the number, street, unit and legal lot.
  const body = $('blockquote pre').text().replace(/\s+/g, ' ');
  const extended = [...body.matchAll(/\b(\d{3}-\d{2}-\d{3}[0-9A-Z]) ?\d\b/gi)];
  if (!extended.length) return;
  const ids = [...new Set(extended.map(m => m[1].replace(/-/g, '').toUpperCase()))];
  if (ids.length !== 1) throw Error('Ambiguous extended parcel numbers');
  const detail = await tools.http.get('https://app1.pinal.gov/Search/Parcel-Details.aspx?parcel_ID=' + ids[0]);
  if (detail.status !== 200) throw Error('Pinal Assessor HTTP ' + detail.status);
  const county = tools.cheerio.load(detail.text());
  if (county('[id="lblParcelNum"]').length !== 1 ||
      county('#lblParcelNum').text().trim().replace(/-/g, '').toUpperCase() !== ids[0]) {
    throw Error('Missing assessor confirmation of extended parcel');
  }
  await tools.capture.save('collateral-detail', detail);
}
