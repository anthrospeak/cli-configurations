import { createHash } from 'crypto';

const host = 'https://officialrecords.lakecountyclerk.org';
const types = { MTG: 41, MTGE: 160, MTGED: 161, MTGEI: 162, MTGC: 163 };

// Approval is per invocation. Re-review the notice and form before updating this digest.
async function openSession(tools, params) {
  if (params?.disclaimerApproved !== true)
    throw Error('Lake Clerk requires explicit params.disclaimerApproved = true');
  const path = '/search/Disclaimer?st=/search/SearchTypeDocType';
  const notice = await tools.http.get(host + path);
  if (notice.status !== 200) throw Error('Lake clerk disclaimer HTTP ' + notice.status);
  const digest = createHash('sha256').update(notice.body).digest('hex');
  if (digest !== 'f95e1c3cc0dd6aae10bd56f888646ffcfb23c8f5e1b6338b9fed6126d41e0503')
    throw Error('Lake clerk disclaimer page changed. Review before accepting');
  const response = await tools.http.request({
    url: host + path, method: 'POST', body: 'disclaimer=true',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  if (response.status !== 302) throw Error('Lake clerk disclaimer POST HTTP ' + response.status);
}

async function post(tools, path, body) {
  const response = await tools.http.request({
    url: host + path, method: 'POST', body,
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-requested-with': 'XMLHttpRequest' },
  });
  if (response.status !== 200) {
    throw Error('Lake clerk ' + path + ' HTTP ' + response.status);
  }
  return response;
}

function usDate(iso) {
  const [year, month, day] = iso.split('-');
  return [month, day, year].join('%2F');
}

export async function list({ from, to, tools, params }) {
  if (Object.keys(params ?? {}).some(k => k !== 'disclaimerApproved')) throw Error('Only the operator consent flag is accepted')
  for (const date of [from, to]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date)
      throw Error('Invalid Lake search date');
  }
  if (from > to) throw Error('Reversed Lake date range');
  await openSession(tools, params);
  const form = await tools.http.get(host + '/search/SearchTypeDocType');
  if (form.status !== 200 || !tools.cheerio.load(form.text())('[name="DocTypes"], #DocTypes').length)
    throw Error('Lake clerk search form unavailable without public access, HTTP ' + form.status);
  const search = await post(tools, '/search/SearchTypeDocType?Length=6',
    'DocTypes=' + Object.values(types).join('%2C') +
    '&DocTypesDisplay_input=&DocTypesDisplay=&DateRangeList=+&RecordDateFrom=' + usDate(from) +
    '&RecordDateTo=' + usDate(to) + '&X-Requested-With=XMLHttpRequest');
  if (/name=["']disclaimer["']/i.test(search.text())) throw Error('Lake clerk requires a disclaimer');
  if (/exceeded the maximum limit/i.test(search.text())) {
    return { rows: [], truncated: true, gaps: ['Repeat the search over a shorter date range'] };
  }
  const result = await post(tools, '/Search/GridResults', 'page=1&pageSize=5000&sort=&group=&filter=');
  const { data, total } = result.json();
  if (!Array.isArray(data) || !Number.isSafeInteger(total)) throw Error('Unexpected Lake clerk grid');
  if (total < data.length || total < 0) throw Error('Inconsistent Lake clerk grid count');
  const rows = data.map(item => {
    const id = String(item.InstrumentNumber).trim();
    if (!/^\d+$/.test(id) || item.BookType !== 'O' || !Object.hasOwn(types, item.DocType)) {
      throw Error('Unexpected Lake mortgage index result');
    }
    return { request_identifier: id, instrumentNumber: id, docType: item.DocType };
  });
  return { rows, portal_total: total, listed_count: rows.length, truncated: rows.length !== total };
}

export async function fetch({ input, tools, params }) {
  if (Object.keys(params ?? {}).some(k => k !== 'disclaimerApproved')) throw Error('Only the operator consent flag is accepted')
  const id = input.instrumentNumber;
  if (Object.keys(input).sort().join() !== 'docType,instrumentNumber,request_identifier' ||
      !Object.hasOwn(types, input.docType) || typeof id !== 'string' ||
      !/^\d{1,12}$/.test(id) || id !== input.request_identifier)
    throw Error('Expected an unchanged Lake Clerk list row');
  await openSession(tools, params);
  // The clerk designates book type 1 as O (Official Records).
  const detail = await tools.http.get(host + '/details/JumpToInstrumentNumber/1/' + id);
  if (detail.status !== 200) throw Error('Lake clerk detail HTTP ' + detail.status);
  const $ = tools.cheerio.load(detail.text());
  const label = $('.detailLabel').filter((_, el) => $(el).text().trim() === 'Doc Type:');
  const code = label.next().text().trim().split(/\s+-/)[0];
  if ($('#hdnInstrumentNumber').val() !== id || !Object.hasOwn(types, code) ||
      (input.docType && code !== input.docType)) throw Error('Mismatched or non-mortgage instrument');
  await tools.capture.save('mortgage', detail);

  const token = $('#hdnTransactionItemId').val();
  if (!/^\d+$/.test(token)) throw Error('No mortgage image identifier');
  const key = encodeURIComponent(token);
  const start = await tools.http.get(host + '/Image/StartImageRetrieval/' + key + '/0');
  if (start.status !== 200) throw Error('Lake image retrieval HTTP ' + start.status);
  const document = await tools.http.get(host + '/Image/DocumentPdfAllPages/' + key);
  if (document.status !== 200 || document.body.subarray(0, 5).toString() !== '%PDF-') {
    throw Error('Lake mortgage PDF unavailable');
  }
  await tools.capture.save('document', document);
}
