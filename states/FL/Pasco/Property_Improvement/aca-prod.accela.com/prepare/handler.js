// Parcel workflows enumerate supplied seed rows. The date window does not filter parcels.
function parcelId(input) {
  const value = input.parcel_id ?? input.parcel?.parcel_identifier ?? input.request_identifier;
  if (typeof value !== 'string' || !/^\d{2}-\d{2}-\d{2}-[A-Z\d]{4}-[A-Z\d]{5}-[A-Z\d]{4}$/i.test(value)) {
    throw Error('Expected a dashed Pasco parcel_id or request_identifier');
  }
  return value.toUpperCase();
}

export async function list({ params }) {
  const rows = params?.rows ?? params?.parcel_ids;
  if (!Array.isArray(rows) || !rows.length) throw Error('Supply params.rows or params.parcel_ids');
  return rows.map(row => ({ request_identifier: parcelId(typeof row === 'string' ? { parcel_id: row } : row) }));
}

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

async function post(tools, $, target, argument, parcel) {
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
  fields[prefix + 'ParcelNo'] = parcel.replace(/-/g, ' ');
  return tools.http.request({
    url: home, method: 'POST',
    headers: { origin, referer: home, 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.keys(fields).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(fields[k])).join('&'),
  });
}

export async function fetch({ input, tools }) {
  const parcel = parcelId(input);
  const form = page(await tools.http.get(home), tools);
  let response = await post(tools, form, 'ctl00$PlaceHolderMain$btnNewSearch', '', parcel);
  const records = new Map();
  if (response.status === 302 || response.status === 303) {
    // A single result redirects to the permit directly.
    records.set(detailUrl(response.headers.location), null);
  } else {
    while (true) {
      const $ = page(response, tools);
      const before = records.size;
      $('a[href*="CapDetail.aspx"]').each((_, a) => {
        records.set(detailUrl($(a).attr('href')), $(a).text().trim());
      });
      if (records.size === before) throw Error(before ? 'Repeated Accela results' : 'No Pasco building permits found');
      const next = $('a').filter((_, a) => /^next\s*>?$/i.test($(a).text().trim())).attr('href');
      const more = /__doPostBack\('([^']+)','([^']*)'\)/.exec(next || '');
      if (!more) {
        const count = /Showing\s+\d+-\d+\s+of\s+(\d+)(\+?)/i.exec($.text());
        if (next || (count && (count[2] || Number(count[1]) !== records.size))) {
          throw Error('Incomplete Accela search results');
        }
        break;
      }
      response = await post(tools, $, more[1], more[2], parcel);
    }
  }

  let index = 0;
  for (const [url, expected] of records) {
    const result = await tools.http.request({ url, headers: { referer: home } });
    const $ = page(result, tools);
    const number = $('#ctl00_PlaceHolderMain_lblPermitNumber').text().trim();
    if (!number || (expected && number !== expected)) throw Error('Permit number mismatch');
    const ids = $('#trParcelList').text().match(/\b\d{2} \d{2} \d{2} [A-Z0-9]{4} [A-Z0-9]{5} [A-Z0-9]{4}\b/gi) || [];
    if (!ids.some(id => id.replace(/ /g, '-') === parcel)) throw Error('Accela parcel mismatch');
    await tools.capture.save('permit-' + (++index), result);

    // Processing history uses the session's currently opened record. Request
    // it immediately after each detail, before opening another record.
    const history = await tools.http.request({
      url: detail + '/GetProcessingData', method: 'POST',
      headers: { 'content-type': 'application/json', referer: url },
      json: { agencyCode: 'PASCO', moduleName: 'Building' },
    });
    if (history.status !== 200 || typeof history.json().d !== 'string') throw Error('Missing Accela processing history');
    await tools.capture.save('processing-' + index, history);
  }
}
