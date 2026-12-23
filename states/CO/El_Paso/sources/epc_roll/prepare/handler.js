// Resolve the file the assessor publishes today. Calendar arithmetic would
// point at a nonexistent file on days without a refresh.
export async function fetch({ tools }) {
  const listing = await tools.http.get('https://assessor.elpasoco.com/assessordata/');
  if (listing.status !== 200) throw Error('Assessor data index HTTP ' + listing.status);
  const $ = tools.cheerio.load(listing.text());
  const links = new Set();
  $('a[href]').each((_, link) => {
    if ($(link).text().trim() === 'EPC Parcel Data') links.add($(link).attr('href'));
  });
  const [url] = links;
  if (links.size !== 1 ||
      !/^https:\/\/epc-assets\.elpasoco\.com\/wp-content\/uploads\/sites\/4\/Data\/EPC-Parcel-Data-\d{8}\.zip$/.test(url))
    throw Error('Expected one official dated EPC Parcel Data download');
  await tools.capture.download('epc', { url });
}
