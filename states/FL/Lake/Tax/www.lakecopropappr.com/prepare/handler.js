// The Property Appraiser accepts its own Alternate Key as the direct parcel selector.
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input);
  const key = input[keys[0]];
  if (
    Object.keys(params || {}).length ||
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    typeof key !== 'string' ||
    !/^\d{7}$/.test(key)
  )
    throw Error('Supply only the Lake Property Appraiser seven-digit Alternate Key as parcel_id');
  const page = await tools.http.get('https://www.lakecopropappr.com/property-details.aspx?AltKey=' + key);
  if (page.status !== 200) throw Error('Lake appraiser HTTP ' + page.status);
  const $ = tools.cheerio.load(page.text());
  const field = (label) =>
    $('td.property_field')
      .filter((_, el) => $(el).text().trim() === label)
      .next()
      .text()
      .trim();
  if (
    field('Alternate Key:') !== key ||
    !/^\d{2}-\d{2}-\d{2}-[A-Z0-9]{4}-[A-Z0-9]{3}-[A-Z0-9]{5}$/.test(field('Parcel Number:'))
  )
    throw Error('Lake appraiser did not return the requested parcel');
  await tools.capture.save('appraiser', page);
}
