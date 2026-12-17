// The recorder's search requires accepting a disclaimer. The county Public
// Trustee publishes the original deed separately from the foreclosure notice.
const url = 'https://elpasopublictrustee.com/GTSSearch/';
const prefix = 'ctl00$ctl00$MainContent$CustomContentPlaceHolder$';

async function get(tools, url) {
  const response = await tools.http.get(url);
  if (response.status !== 200) throw Error('Recorder GET HTTP ' + response.status);
  return response;
}

async function post(tools, url, $, target, fields) {
  const form = { __EVENTTARGET: target, __EVENTARGUMENT: '' };
  $('input[type="hidden"][name]').each((_, field) => {
    form[$(field).attr('name')] = $(field).attr('value') || '';
  });
  Object.assign(form, fields, { __EVENTTARGET: target });
  const body = Object.entries(form)
    .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
    .join('&');
  return tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
}

async function search(tools, fields) {
  const home = tools.cheerio.load((await get(tools, url)).text());
  if (!home('#txtForeclosureNumber').length) throw Error('Trustee search unavailable');
  const result = await post(tools, url, home, '', { ...fields, [prefix + 'btnSearch']: 'Search' });
  if (result.status !== 200) throw Error('Trustee search HTTP ' + result.status);
  return tools.cheerio.load(result.text());
}

// Date bounds apply to NED recording. Fetch reads the original trust deed,
// whose recording date and reception number are separate from the NED.
export async function list({ tools, from, to }) {
  const $ = await search(tools, {
    [prefix + 'txtNedDate1']: from,
    [prefix + 'txtNedDate2']: to,
  });
  const rows = [];
  const seen = new Set();
  $('a[id*="gvSearchResults_linkBtn_"]').each((_, a) => {
    const id = $(a).text().trim();
    if (!/^EPC\d{9}$/.test(id) || seen.has(id)) throw Error('Invalid trustee result');
    seen.add(id);
    rows.push({ request_identifier: id });
  });
  if (!rows.length) throw Error('No trustee search results');
  const truncated = $('a[id*="BottomPager_Page_"]').length > 1;
  return { rows, listed_count: rows.length, truncated,
    gaps: truncated ? ['More trustee pages. Narrow the NED date range.'] : [] };
}

export async function fetch({ input, tools }) {
  const file = input.request_identifier;
  if (typeof file !== 'string' || !/^EPC\d{9}$/.test(file) || Object.keys(input).length !== 1)
    throw Error('Expected only a Public Trustee file identifier');
  const parse = (response) => tools.cheerio.load(response.text());
  const rows = await search(tools, { [prefix + 'txtForeclosureNumber']: file });
  const links = rows('a[id*="gvSearchResults_linkBtn_"]');
  if (links.length !== 1 || links.text().trim() !== file) throw Error('Ambiguous trustee file');
  function target(link) {
    const event = link.attr('href')?.match(/__doPostBack\('([^']+)'/);
    if (!event) throw Error('Missing trustee navigation');
    return event[1];
  }
  const selected = await post(tools, url, rows, target(links), {});
  if (selected.status !== 302 || selected.headers.location !== '/GTSSearch/foreclosure')
    throw Error('Trustee file unavailable');
  const property = await get(tools, url + 'foreclosure');
  const tab = parse(property);
  const basics = tab('a').filter((_, a) => tab(a).text().trim() === 'Basics');
  const response = await post(tools, url + 'foreclosure', tab, target(basics), {});
  const details = parse(response);
  for (const page of [tab, details]) {
    if (page('#pnlDetails p').first().text().trim() !== 'Public Trustee Number: ' + file)
      throw Error('Trustee file mismatch');
  }
  const deed = details('h2')
    .filter((_, h) => details(h).text().trim() === 'Deed of Trust')
    .next('dl');
  const value = (key) =>
    deed
      .find('dt')
      .filter((_, el) => details(el).text().trim() === key)
      .next('dd')
      .text()
      .trim();
  if (response.status !== 200 || !/^\d{9}$/.test(value('Reception #')) || !value('Recorded Date'))
    throw Error('Missing original deed of trust');
  await tools.capture.save('trustee-property', property);
  await tools.capture.save('trustee-basics', response);

  // Look up candidates by house number. Never select a parcel just because
  // its house number matches. Compare all street components including suite.
  const site = tab('h2').filter((_, h) => tab(h).text().trim() === 'Property').next('dl');
  const address = site.find('dt').filter((_, dt) => tab(dt).text().trim() === 'Address')
    .next('dd').text().trim().split(/[\r\n]/)[0];
  const street = normalize(address);
  const number = street.match(/^([1-9]\d{0,6}) /)?.[1];
  if (!number) throw Error('Missing trustee street');
  const lookup = await tools.http.request({
    method: 'GET',
    url: 'https://maps.pprbd.org/server/rest/services/Permits_Full_B_WM/MapServer/0/query',
    multiValueQueryString: {
      where: ['AddressLow=' + number],
      returnGeometry: ['false'], f: ['json'],
      outFields: ['parcel,AddressLow,AddressHigh,AddressSuite,StreetName,StreetType,StreetDir,StreetState,EPC_BOCC_DistrictNum,PermitDate,PermitNum'],
    },
  });
  if (lookup.status !== 200) throw Error('Street lookup HTTP ' + lookup.status);
  const data = lookup.json();
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete street lookup');
  const ids = new Set(data.features.map(f => f.attributes)
    .filter(p => sameStreet(p, street)).map(p => p.parcel));
  if (ids.size !== 1) throw Error('Missing or ambiguous street schedule');
  await tools.capture.save('street-search', lookup);
  await captureCard(tools, [...ids][0]);
}

function normalize(value) {
  const suffixes = { DRIVE: 'DR', STREET: 'ST', ROAD: 'RD', AVENUE: 'AVE', COURT: 'CT',
    LANE: 'LN', CIRCLE: 'CIR', PLACE: 'PL', BOULEVARD: 'BLVD', TRAIL: 'TRL', PARKWAY: 'PKWY' };
  return value.trim().toUpperCase().replace(/\s+/g, ' ')
    .replace(/ (?:APT|UNIT|SUITE|STE|#)\s*([A-Z0-9-]+)$/, ' #$1')
    .replace(/ ([A-Z]+)(?= #|$)/, (word, key) => ' ' + (suffixes[key] || key));
}

function sameStreet(p, street) {
  return p.AddressLow === p.AddressHigh && p.StreetState === 'CO' && p.EPC_BOCC_DistrictNum > 0 &&
    /^\d{10}$/.test(p.parcel) && p.StreetName &&
    normalize([p.AddressLow, p.StreetDir, p.StreetName, p.StreetType,
      p.AddressSuite?.trim() ? '#' + p.AddressSuite.trim() : ''].filter(Boolean).join(' ')) === street;
}

async function captureCard(tools, id) {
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
  if (card.id !== id || card.parcel?.header?.par !== id || !card.active)
    throw Error('Inactive or mismatched parcel');
  await tools.capture.save('card', response);
}
