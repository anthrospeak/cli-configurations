const origin = 'https://aca-prod.accela.com';
const home = origin + '/PASCO/Cap/CapHome.aspx?module=Building';
const detail = origin + '/PASCO/Cap/CapDetail.aspx';

function detailUrl(href) {
  // Only replay record keys, never follow an arbitrary search link or redirect.
  if (!/^(?:https:\/\/aca-prod\.accela\.com)?\/PASCO\/Cap\/CapDetail\.aspx\?/i.test(href)) {
    throw Error('Unexpected Pasco detail URL');
  }
  const keys = ['capID1', 'capID2', 'capID3'].map(key => {
    const match = new RegExp('[?&]' + key + '=([A-Z0-9]+)(?:&|$)', 'i').exec(href);
    if (!match) throw Error('Missing Pasco record key ' + key);
    return key + '=' + match[1];
  });
  return detail + '?Module=Building&TabName=Building&' + keys.join('&') + '&agencyCode=PASCO';
}

function page(response, tools) {
  if (response.status !== 200) throw Error('Pasco Accela HTTP ' + response.status);
  return tools.cheerio.load(response.text());
}

async function post(tools, $, target, argument, filters) {
  const fields = {};
  $('input[type="hidden"][name]').each((_, el) => {
    fields[$(el).attr('name')] = $(el).attr('value') || '';
  });
  if (!fields.__VIEWSTATE) throw Error('Missing Accela search form');
  fields.__EVENTTARGET = target;
  fields.__EVENTARGUMENT = argument;
  const prefix = 'ctl00$PlaceHolderMain$generalSearchForm$txtGS';
  for (const key of ['StartDate', 'EndDate']) {
    fields[prefix + key] = $('input[name="' + prefix + key + '"]').attr('value') || '';
  }
  for (const [key, value] of Object.entries(filters)) fields[prefix + key] = value;
  return tools.http.request({
    url: home, method: 'POST',
    headers: { origin, referer: home, 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.keys(fields).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(fields[k])).join('&'),
  });
}

function recordKey(url) {
  return ['capID1', 'capID2', 'capID3'].map(key => new RegExp('[?&]' + key + '=([A-Z0-9]+)&').exec(url)[1]).join('-');
}

async function search(tools, filters, window) {
  const form = page(await tools.http.get(home), tools);
  let response = await post(tools, form, 'ctl00$PlaceHolderMain$btnNewSearch', '', filters);
  const records = new Map();
  if (response.status === 302 || response.status === 303) {
    records.set(detailUrl(response.headers.location), null);
    return { records };
  }
  // Every page must add distinct records. Stop at the last page, never at a row cutoff.
  while (true) {
    const $ = page(response, tools);
    const before = records.size;
    $('a[id$="_hlPermitNumber"][href*="CapDetail.aspx"]').each((_, a) => {
      const row = $(a).closest('tr');
      const url = detailUrl($(a).attr('href'));
      const number = $(a).text().trim();
      const type = row.find('[id$="_lblType"]').text().trim();
      if (!number || !type || records.has(url)) throw Error('Invalid or repeated Accela result');
      const stamp = row.find('[id$="_lblUpdatedTime"]').text().trim();
      const iso = stamp.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$1-$2');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso < window.from || iso > window.to) {
        throw Error('Accela search date outside requested window');
      }
      records.set(url, { number, type });
    });
    if (records.size === before) {
      if (!before && /no records found|no records to display|no results found/i.test($.text())) return { records };
      throw Error('Unrecognized Accela search results');
    }
    const next = $('a').filter((_, a) => /^next\s*>?$/i.test($(a).text().trim())).attr('href');
    const more = /__doPostBack\('([^']+)','([^']*)'\)/.exec(next || '');
    if (!more) {
      const count = /Showing\s+\d+-\d+\s+of\s+(\d+)(\+?)/i.exec($.text());
      return { records, truncated: Boolean(next || !count || count[2] || Number(count[1]) !== records.size) };
    }
    response = await post(tools, $, more[1], more[2], filters);
  }
}

// Record creation dates are search criteria only. They do not establish issuance.
export async function list({ from, to, tools, params }) {
  if (Object.keys(params || {}).length || ![from, to].every(day =>
    typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day) || from > to) {
    throw Error('Pasco permit list requires only an inclusive date range');
  }
  const us = date => date.slice(5).replace('-', '/') + '/' + date.slice(0, 4);
  const { records, truncated } = await search(tools, { StartDate: us(from), EndDate: us(to) }, { from, to });
  const rows = [];
  for (const [url, result] of records) {
    const info = result || (await readDetail(tools, url));
    rows.push({ request_identifier: info.number, record_key: recordKey(url) });
  }
  return { rows, truncated: Boolean(truncated), gaps: truncated ? ['Accela result count or paging incomplete'] : [] };
}

async function readDetail(tools, url) {
  const response = await tools.http.request({ url, headers: { referer: home } });
  const $ = page(response, tools);
  const number = $('#ctl00_PlaceHolderMain_lblPermitNumber').text().trim();
  const type = $('#ctl00_PlaceHolderMain_lblPermitType').text().trim();
  if (!number || !type) throw Error('Missing Accela record');
  return { response, number, type };
}

export async function fetch({ input, params, tools }) {
  const { request_identifier: number, record_key: key } = input;
  if (Object.keys(params || {}).length || Object.keys(input).length !== 2 ||
      typeof number !== 'string' || !/^[A-Z0-9]+(?:[.-][A-Z0-9]+)*$/.test(number) ||
      typeof key !== 'string' || !/^[A-Z0-9]+-[A-Z0-9]+-[A-Z0-9]+$/.test(key)) {
    throw Error('Use an unchanged Pasco permit list row');
  }
  const [one, two, three] = key.split('-');
  const url = detailUrl(detail + '?capID1=' + one + '&capID2=' + two + '&capID3=' + three);
  const record = await readDetail(tools, url);
  if (record.number !== number) throw Error('Accela permit identity mismatch');
  await tools.capture.save('permit-1', record.response);
}
