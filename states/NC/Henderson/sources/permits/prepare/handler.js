const origin = 'https://co-henderson-nc.smartgovcommunity.com';
const landing = origin + '/PermittingPublic/PermitLandingPagePublic/Index/';
const validKey = (k) =>
  typeof k === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(k);
const validNumber = (s) =>
  typeof s === 'string' && /^[A-Z0-9][A-Z0-9./ -]{0,59}$/.test(s);
function validDate(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
function iso(s) {
  const date = s.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2');
  return validDate(date) ? date : null;
}
const rec = 'td[aria-label="Record number"] > span';
function checkPage($, number, key) {
  return (
    validNumber(number) &&
    validKey(key) &&
    $('input#Id').length === 1 &&
    $('input#Id').attr('value') === key &&
    $(rec).length === 1 &&
    $(rec).text().trim() === number
  );
}
const search = origin + '/ApplicationPublic/ApplicationSearchAdvanced';
// SmartGov's public advanced-search form uses a per-submit timestamp with
// five random letters. The form state and cookies never enter a list row.
function stamp() {
  const letter = () => String.fromCharCode(97 + Math.floor(Math.random() * 26));
  const s = letter() + String(Math.floor(Date.now() / 1000) * 1000) + letter();
  const i = Math.floor(Math.random() * 10);
  return s.slice(0, i) + letter() + letter() + letter() + s.slice(i);
}
const usDate = (d) => d.slice(5, 7) + '/' + d.slice(8) + '/' + d.slice(0, 4);
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !validDate(from) ||
    !validDate(to) ||
    from > to
  )
    throw Error('EXPECTED_DATES_ONLY');
  const page = await tools.http.get(search);
  if (page.status !== 200) throw Error('SEARCH_UNAVAILABLE');
  const form = tools.cheerio.load(page.text());
  const conv = form('input[name="_conv"]').attr('value');
  if (!/^\d+$/.test(conv)) throw Error('INVALID_SEARCH_FORM');
  async function post(action, index) {
    const body =
      '_conv=' +
      conv +
      '&IssuedOn=' +
      encodeURIComponent(usDate(from) + ' To ' + usDate(to)) +
      '&__submitFormValidator__=' +
      stamp() +
      (action === 'Search' ? '' : '&ILS-Ajax=Y') +
      (index ? '&_applicationSearchPage=' + index : '');
    const res = await tools.http.request({
      method: 'POST',
      url: search + '/' + action,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (res.status !== 200) throw Error('SEARCH_FAILED');
    return res;
  }
  if ((await post('ValidateFormEntries')).json()?.status !== 'success')
    throw Error('INVALID_DATE_WINDOW');
  const rows = [],
    seen = new Set(),
    numbers = new Set();
  let total;
  for (let index = 0; ; index++) {
    const $ = tools.cheerio.load(
      (await post(index ? 'SearchPage' : 'Search', index)).text(),
    );
    const scope = index ? $.root() : $('#search-results:not(.hidden-element)');
    const count = scope.find('.muted').first().text().trim();
    const match = /^(?:Page (\d+) of )?(\d+) results?$/i.exec(count);
    const n = match?.[2];
    if (match?.[1] && Number(match[1]) !== index + 1)
      throw Error('INCORRECT_PAGE');
    if (
      !index &&
      !n &&
      scope.find('.alert-info').text().trim() === 'No results found'
    ) {
      total = 0;
      break;
    }
    if (
      !n ||
      !Number.isSafeInteger(Number(n)) ||
      (index && Number(n) !== total)
    )
      throw Error('INVALID_RESULT_COUNT');
    total = Number(n);
    const items = scope.find('.search-result-item');
    if (!items.length || items.length + rows.length > total)
      throw Error('INCOMPLETE_LIST');
    items.each((_, item) => {
      const a = $(item).find('.search-result-title a');
      const key =
        /^FormSupport\.submitAction\(\s*'Detail\/([a-f0-9-]+)'\s*\);$/.exec(
          a.attr('onclick'),
        )?.[1];
      const number = a.text().trim();
      if (
        a.length !== 1 ||
        !validKey(key) ||
        !validNumber(number) ||
        seen.has(key) ||
        numbers.has(number)
      )
        throw Error('INVALID_LIST_RECORD');
      seen.add(key);
      numbers.add(number);
      rows.push({ request_identifier: number, record_id: key, from, to });
    });
    if (rows.length === total) break;
  }
  return {
    rows,
    portal_total: total,
    listed_count: rows.length,
    truncated: false,
    gaps: [],
  };
}
export async function fetch({ input, params, tools }) {
  const { request_identifier: number, record_id: key, from, to } = input ?? {};
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {})
      .sort()
      .join() !== 'from,record_id,request_identifier,to' ||
    !validNumber(number) ||
    !validKey(key) ||
    !validDate(from) ||
    !validDate(to) ||
    from > to
  )
    throw Error('INVALID_PERMIT_ROW');
  const res = await tools.http.get(landing + key);
  if (res.status !== 200) throw Error('MISSING_PERMIT');
  const $ = tools.cheerio.load(res.text());
  const issued = $(
    '.case-main-section-table-right td.project-section-field-label',
  )
    .filter((_, e) => $(e).text().trim() === 'Issued')
    .next();
  const date = iso(issued.text().trim());
  if (
    !checkPage($, number, key) ||
    issued.length !== 1 ||
    !date ||
    date < from ||
    date > to
  )
    throw Error('PERMIT_MISMATCH');
  await tools.capture.save('permit', res);
}
