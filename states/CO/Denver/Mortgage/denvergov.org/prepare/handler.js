const base = 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/';
function schedule(input) {
  const values = [
    input.parcel_id,
    input.parcel?.parcel_identifier,
    input.request_identifier,
    input.source_identifier,
    input.property?.parcel_identifier,
  ].filter((x) => x != null);
  const id = values[0];
  if (
    typeof id !== 'string' ||
    !/^\d{13}$/.test(id) ||
    values.some((x) => x !== id) ||
    (input.county && input.county !== 'Denver')
  )
    throw Error('Expected a single Denver schedule as 13 digits of text');
  const query =
    typeof input.multiValueQueryString === 'string'
      ? JSON.parse(input.multiValueQueryString)
      : input.multiValueQueryString;
  if (query?.where && (query.where.length !== 1 || query.where[0] !== "SCHEDNUM='" + id + "'"))
    throw Error('Seed schedule mismatch');
  return id;
}

async function query(tools, key, path, where, fields = '*', extra = {}) {
  const response = await tools.http.request({
    url: base + path + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
      ...extra,
    },
  });
  if (response.status !== 200) throw Error(key + ' HTTP ' + response.status);
  const data = response.json();
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Denver ' + key);
  await tools.capture.save(key, response);
  return data.features.map((x) => x.attributes);
}

export async function fetch({ input, tools }) {
  const id = schedule(input);
  const where = "SCHEDNUM='" + id + "'";
  const parcels = await query(tools, 'parcel', 'ODC_PROP_PARCELS_A/FeatureServer/245', where, '*', {
    returnGeometry: ['true'],
    outSR: ['4326'],
  });
  const p = parcels[0];
  if (
    parcels.length !== 1 ||
    p.SCHEDNUM !== id ||
    !p.SITUS_ADDR_NBR ||
    !p.SITUS_STR_NAME ||
    p.SITUS_CITY !== 'DENVER' ||
    p.SITUS_STATE !== 'CO'
  )
    throw Error('Expected one Denver situs');
  const seed = input.address;
  function check(x, y) {
    if (x != null && String(x).trim().toUpperCase() !== String(y ?? '').toUpperCase())
      throw Error('Seed address mismatch');
  }
  check(seed?.street_number, p.SITUS_ADDR_NBR);
  check(seed?.street_name, p.SITUS_STR_NAME);
  check(seed?.street_suffix_type, p.SITUS_STR_NAME_POST_TYPE);
  check(seed?.street_pre_directional_text, p.SITUS_STR_NAME_PRE_DIR);
  check(seed?.street_post_directional_text, p.SITUS_STR_NAME_POST_DIR);
  check(seed?.unit_identifier, p.SITUS_UNIT_IDENT);
  check(seed?.postal_code, p.SITUS_ZIP?.slice(0, 5));
  check(seed?.city_name, p.SITUS_CITY);
  check(seed?.state_code, 'CO');
  check(seed?.county_name, 'Denver');
  const file = input.trustee_number;
  const instrument = input.instrument_number;
  if (file != null && (typeof file !== 'string' || !/^\d{4}-\d{6}$/.test(file)))
    throw Error('Invalid Denver trustee file');
  if (instrument != null && (typeof instrument !== 'string' || !/^\d{8,12}$/.test(instrument)))
    throw Error('Invalid reception');
  const url = 'https://denvergov.org/foreclosuresearch/';
  const detail = url + 'foreclosure';
  const prefix = 'ctl00$ctl00$MainContent$CustomContentPlaceHolder$';
  const parse = (response) => {
    if (response.status !== 200) throw Error('Denver trustee HTTP ' + response.status);
    return tools.cheerio.load(response.text());
  };
  async function post(endpoint, $, target, fields = {}) {
    const data = { __EVENTTARGET: target, __EVENTARGUMENT: '', ...fields };
    $('input[type=hidden][name^="__"]').each((_, el) => {
      data[$(el).attr('name')] = $(el).attr('value') || '';
    });
    if (!data.__VIEWSTATE) throw Error('Missing Web Forms state');
    const body = Object.entries(data)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&');
    return tools.http.request({
      method: 'POST',
      url: endpoint,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
  }
  function event(a) {
    const m = a.attr('href')?.match(/__doPostBack\('([^']+)'/);
    if (a.length !== 1 || !m) throw Error('Missing or ambiguous trustee selection');
    return m[1];
  }
  let home = await tools.http.get(url);
  // ASP.NET may redirect the first request while establishing a session.
  for (let i = 0; i < 3 && home.status === 302; i++) {
    const location = home.headers.location;
    if (!/^\/foreclosuresearch\/(?:default)?(?:\?AspxAutoDetectCookieSupport=1)?$/i.test(location))
      throw Error('Unexpected trustee redirect');
    home = await tools.http.get('https://denvergov.org' + location);
  }
  const fields = file
    ? { [prefix + 'txtForeclosureNumber']: file }
    : {
        [prefix + 'txtStreet']: p.SITUS_ADDR_NBR,
        [prefix + 'txtZipCode']: p.SITUS_ZIP.slice(0, 5),
      };
  const results = parse(
    await post(url, parse(home), '', { ...fields, [prefix + 'btnSearch']: 'Search' }),
  );
  const link = results('a[id*="gvSearchResults_linkBtn_"]');
  const actual = link.text().trim();
  if (
    link.length !== 1 ||
    results('[id*="BottomPager_Page_1"]').length ||
    !/^\d{4}-\d{6}$/.test(actual) ||
    (file && actual !== file)
  )
    throw Error('Expected one Denver filing. Supply trustee_number for multiple notices.');
  const selected = await post(url, results, event(link));
  if (selected.status !== 302 || selected.headers.location !== '/foreclosuresearch/foreclosure')
    throw Error('Trustee navigation failed');
  const property = await tools.http.get(detail);
  const a = parse(property);
  const basics = await post(
    detail,
    a,
    event(a('a').filter((_, el) => a(el).text().trim() === 'Basics')),
  );
  const b = parse(basics);
  for (const $ of [a, b])
    if ($('#pnlDetails p').first().text().trim() !== 'Public Trustee Number: ' + actual)
      throw Error('Trustee file mismatch');
  const deed = b('h2')
    .filter((_, el) => b(el).text().trim() === 'Deed of Trust')
    .next('dl');
  const reception = deed
    .find('dt')
    .filter((_, el) => b(el).text().trim() === 'Reception #')
    .next('dd')
    .text()
    .trim();
  if (!/^\d{8,12}$/.test(reception) || (instrument && reception !== instrument))
    throw Error('Deed of trust reception mismatch');
  await tools.capture.save('property-' + actual, property);
  await tools.capture.save('deed-' + reception, basics);
}
