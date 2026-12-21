const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const street = (v) => clean(v).replace(/ (?:STE |UNIT |APT |#\s*)/, ' #');

function validSite(site, city) {
  return (
    /^[1-9]\d*[A-Z]? [A-Z0-9 #.'-]+$/.test(site) &&
    /^[A-Z][A-Z '-]*$/.test(city) &&
    !/\b(?:UNKNOWN|UNASSIGNED|NONE|NULL|VACANT|TBD|UNAVAILABLE|UNDETERMINED|PENDING|NA|NOT ASSIGNED|NO (?:SITUS|ADDRESS)|ADDRESS UNKNOWN)\b/.test(
      site + ' ' + city,
    ) &&
    !/\b(?:PO BOX|P O BOX)\b/.test(site) &&
    (!site.includes('#') ||
      (/ #([A-Z0-9-]+)$/.test(site) && site.indexOf('#') === site.lastIndexOf('#')))
  );
}
async function acquireParcel({ input, params = {}, tools }) {
  const id = input?.parcel_id;
  if (
    Object.keys(params).length ||
    Object.keys(input ?? {}).length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{4}-\d{2}-\d-\d{2}-\d{3}$/.test(id)
  )
    throw Error('Expected only parcel_id with a dashed Arapahoe AIN');
  const root = 'https://taxsearch.arapahoegov.com/';
  // Resolve the AIN with the Treasurer's own public form. The redirect names the bill.
  const page = await tools.http.get(root);
  if (page.status !== 200) throw Error('Treasurer search HTTP ' + page.status);
  const $ = tools.cheerio.load(page.text());
  const fields = [];
  function add(name, value) {
    fields.push(encodeURIComponent(name) + '=' + encodeURIComponent(value));
  }
  $('input[type=hidden][name]').each((_, e) => add($(e).attr('name'), $(e).attr('value') ?? ''));
  add('ctl00$ContentPlaceHolder1$txtAIN', id);
  add('ctl00$ContentPlaceHolder1$btnByAIN', 'Search');
  const search = await tools.http.request({
    url: root,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: fields.join('&'),
  });
  const pin = String(search.headers.location ?? '').match(/^\/ReReport\.aspx\?PIN=(03\d{7})$/)?.[1];
  if (search.status !== 302 || !pin) throw Error('No unique Treasurer real estate bill for AIN');
  for (const [key, page] of [
    ['bill', 'ReReport.aspx'],
    ['prior', 'PrevYear.aspx'],
  ]) {
    const res = await tools.http.request({
      url: root + page,
      method: 'GET',
      multiValueQueryString: { PIN: [pin] },
    });
    if (res.status !== 200) throw Error('Treasurer ' + key + ' HTTP ' + res.status);
    const html = tools.cheerio.load(res.text());
    const field = (k) => {
      const node = html('#ContentPlaceHolder1_lbl' + k);
      if (node.length > 1) throw Error('Duplicate ' + k);
      return clean(node.text());
    };
    if (
      field('AIN') !== id ||
      field('PIN') !== pin ||
      (key === 'bill' && !validSite(street(field('Address')), field('City')))
    )
      throw Error('Treasurer parcel or address mismatch');
    await tools.capture.save(key, res);
  }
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
