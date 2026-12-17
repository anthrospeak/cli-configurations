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

function building(type) {
  return /^(?:Residential|Commercial|Building|Electrical|Plumbing|Mechanical|Roofing|Demolition|Pool|Fence|Solar|Mobile Home)\b/i.test(type);
}

async function search(tools, filters, window) {
  const form = page(await tools.http.get(home), tools);
  let response = await post(tools, form, 'ctl00$PlaceHolderMain$btnNewSearch', '', filters);
  const records = new Map();
  if (response.status === 302 || response.status === 303) {
    records.set(detailUrl(response.headers.location), null);
    return { records };
  }
  for (let n = 1; n <= 25; n++) {
    const $ = page(response, tools);
    const before = records.size;
    $('a[id$="_hlPermitNumber"][href*="CapDetail.aspx"]').each((_, a) => {
      const row = $(a).closest('tr');
      const url = detailUrl($(a).attr('href'));
      const number = $(a).text().trim();
      const type = row.find('[id$="_lblType"]').text().trim();
      if (!number || !type || records.has(url)) throw Error('Invalid or repeated Accela result');
      if (window) {
        const stamp = row.find('[id$="_lblUpdatedTime"]').text().trim();
        const iso = stamp.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$1-$2');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso < window.from || iso > window.to) {
          throw Error('Accela search date outside requested window');
        }
      }
      records.set(url, { number, type });
    });
    if (records.size === before) {
      if (!before && /no records found|no records to display|no results found/i.test($.text())) return { records };
      throw Error('Unrecognized Accela search results');
    }
    const next = $('a').filter((_, a) => /^next\s*>?$/i.test($(a).text().trim())).attr('href');
    const more = /__doPostBack\('([^']+)','([^']*)'\)/.exec(next || '');
    if (!more || n === 25) {
      const count = /Showing\s+\d+-\d+\s+of\s+(\d+)(\+?)/i.exec($.text());
      return { records, truncated: Boolean(next || !count || count[2] || Number(count[1]) !== records.size) };
    }
    response = await post(tools, $, more[1], more[2], filters);
  }
}

// Record creation dates are search criteria only. They do not establish issuance.
export async function list({ from, to, tools }) {
  const us = date => date.slice(5).replace('-', '/') + '/' + date.slice(0, 4);
  const { records, truncated } = await search(tools, { StartDate: us(from), EndDate: us(to) }, { from, to });
  const rows = [];
  for (const [url, result] of records) {
    const info = result || (await readDetail(tools, url));
    if (building(info.type)) rows.push({ request_identifier: info.number, record_key: recordKey(url) });
  }
  return { rows, truncated: Boolean(truncated), gaps: truncated ? ['Accela result count or paging incomplete'] : [] };
}

async function readDetail(tools, url) {
  const response = await tools.http.request({ url, headers: { referer: home } });
  const $ = page(response, tools);
  const number = $('#ctl00_PlaceHolderMain_lblPermitNumber').text().trim();
  const type = $('#ctl00_PlaceHolderMain_lblPermitType').text().trim();
  if (!number || !type) throw Error('Missing Accela record');
  const ids = $('#trParcelList').text().match(/\b\d{2} \d{2} \d{2} [A-Z0-9]{4} [A-Z0-9]{5} [A-Z0-9]{4}\b/gi) || [];
  return { response, number, type, ids: [...new Set(ids.map(id => id.replace(/ /g, '-')))] };
}

export async function fetch({ input, tools }) {
  const id = input.request_identifier ?? input.parcel_id;
  if (typeof id !== 'string') throw Error('Missing Pasco record identifier');
  let records;
  let parcel;
  if (Object.keys(input).length === 1 && /^\d{2}-\d{2}-\d{2}-[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}$/.test(id)) {
    parcel = id;
    const result = await search(tools, { ParcelNo: parcel.replace(/-/g, ' ') });
    if (result.truncated) throw Error('Incomplete Accela parcel results');
    records = result.records;
  } else {
    const key = input.record_key;
    if (Object.keys(input).length !== 2 || !input.request_identifier || !/^[A-Z0-9-]+$/.test(id) ||
        typeof key !== 'string' || !/^[A-Z0-9]+-[A-Z0-9]+-[A-Z0-9]+$/.test(key)) throw Error('Invalid Accela record key');
    const [one, two, three] = key.split('-');
    const url = detailUrl(detail + '?capID1=' + one + '&capID2=' + two + '&capID3=' + three);
    records = new Map([[url, { number: id }]]);
  }
  let index = 0;
  for (const [url, expected] of records) {
    if (expected?.type && !building(expected.type)) continue;
    const result = await readDetail(tools, url);
    if (expected && (result.number !== expected.number || (expected.type && expected.type !== result.type))) {
      throw Error('Accela permit identity mismatch');
    }
    if (!building(result.type) || result.ids.length !== 1 || (parcel && parcel !== result.ids[0])) {
      throw Error('Missing or ambiguous Accela permit parcel or type');
    }
    await tools.capture.save('permit-' + (++index), result.response);
  }
  if (!index) throw Error('No Pasco building permits found');
}
