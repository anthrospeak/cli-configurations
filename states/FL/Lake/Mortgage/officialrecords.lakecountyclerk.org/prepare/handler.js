const host = 'https://officialrecords.lakecountyclerk.org';
const types = { MTG: 41, MTGE: 160, MTGED: 161, MTGEI: 162, MTGC: 163 };

async function post(tools, path, body) {
  const response = await tools.http.request({
    url: host + path, method: 'POST', body,
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-requested-with': 'XMLHttpRequest' },
  });
  if (response.status !== 200 && !(path.includes('Disclaimer') && response.status === 302)) {
    throw Error('Lake clerk ' + path + ' HTTP ' + response.status);
  }
  return response;
}

function usDate(iso) {
  const [year, month, day] = iso.split('-');
  return [month, day, year].join('%2F');
}

export async function list({ from, to, tools }) {
  await post(tools, '/search/Disclaimer?st=/search/SearchTypeDocType', 'disclaimer=true');
  const search = await post(tools, '/search/SearchTypeDocType?Length=6',
    'DocTypes=' + Object.values(types).join('%2C') +
    '&DocTypesDisplay_input=&DocTypesDisplay=&DateRangeList=+&RecordDateFrom=' + usDate(from) +
    '&RecordDateTo=' + usDate(to) + '&X-Requested-With=XMLHttpRequest');
  if (/exceeded the maximum limit/i.test(search.text())) {
    return { rows: [], truncated: true, gaps: ['Repeat the search over a shorter date range'] };
  }
  const result = await post(tools, '/Search/GridResults', 'page=1&pageSize=5000&sort=&group=&filter=');
  const { data, total } = result.json();
  if (!Array.isArray(data) || !Number.isSafeInteger(total)) throw Error('Unexpected Lake clerk grid');
  const rows = data.map(item => {
    const id = String(item.InstrumentNumber).trim();
    if (!/^\d+$/.test(id) || item.BookType !== 'O' || !Object.hasOwn(types, item.DocType)) {
      throw Error('Unexpected Lake mortgage index result');
    }
    return { request_identifier: id, instrumentNumber: id, docType: item.DocType };
  });
  return { rows, portal_total: total, listed_count: rows.length, truncated: rows.length !== total };
}

export async function fetch({ input, tools }) {
  const id = input.instrumentNumber ?? input.request_identifier;
  if (typeof id !== 'string' || !/^\d{1,12}$/.test(id) ||
      (input.request_identifier && id !== input.request_identifier)) {
    throw Error('Supply the Lake Clerk instrument number as text');
  }
  await post(tools, '/search/Disclaimer?st=/search/SearchTypeInstrumentNumber', 'disclaimer=true');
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
  if (!token) throw Error('No mortgage image identifier');
  const key = encodeURIComponent(token);
  const start = await tools.http.get(host + '/Image/StartImageRetrieval/' + key + '/0');
  if (start.status !== 200) throw Error('Lake image retrieval HTTP ' + start.status);
  const document = await tools.http.get(host + '/Image/DocumentPdfAllPages/' + key);
  if (document.status !== 200 || document.body.subarray(0, 5).toString() !== '%PDF-') {
    throw Error('Lake mortgage PDF unavailable');
  }
  await tools.capture.save('document', document);
}
