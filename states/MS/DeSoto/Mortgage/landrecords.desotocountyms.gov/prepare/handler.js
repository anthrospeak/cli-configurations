const base = 'https://landrecords.desotocountyms.gov/AcclaimWeb/';
function iso(value) {
  const [m, d, y] = value.split('/');
  return [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-');
}
function detail($) {
  $('script,style').remove();
  const t = $('body').text().replace(/\s+/g, ' ');
  const m = t.match(
    /Record Date:\s*(\d+\/\d+\/\d{4}) Book Type:\s*T - TRUST DEED Book \/ Page:\s*(\d+\/\d+) Map #:\s*Number Of Pages:\s*(\d+) Doc Type:\s*T\/D - TRUST DEEDS Grantor\(s\):/i,
  );
  const id = $('#hdnTransactionItemId').val(),
    instrument = $('#hdnInstrumentNumber').val();
  if (
    !m ||
    !/^\d+$/.test(id) ||
    !/^\d+$/.test(instrument) ||
    !(Number(m[3]) > 0)
  )
    throw Error('Not a recorded DeSoto trust deed');
  return {
    id,
    instrument,
    recorded: iso(m[1]),
    book_page: m[2],
    pages: Number(m[3]),
    text: t,
  };
}
async function post(tools, path, fields) {
  const response = await tools.http.request({
    url: base + path,
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: Object.entries(fields)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  });
  if (
    response.status !== 200 &&
    !(
      path === 'search/Disclaimer' &&
      response.status === 302 &&
      response.headers.location?.includes('/AcclaimWeb/')
    )
  )
    throw Error('Acclaim HTTP ' + response.status);
  return response;
}
async function consent(tools, params) {
  if (params?.acceptDisclaimer !== true || Object.keys(params).length !== 1)
    throw Error(
      'Confirm the Acclaim public records disclaimer with acceptDisclaimer',
    );
  const home = await tools.http.get(base);
  if (
    !home.text().includes('The County presents') ||
    !home.text().includes('DeSoto County') ||
    !home.text().includes('I accept the conditions above.') ||
    !home.text().includes('/AcclaimWeb/search/Disclaimer')
  )
    throw Error('Review current Acclaim disclaimer');
  await post(tools, 'search/Disclaimer', { Disclaimer: 'true' });
}
export async function list({ from, to, tools, params }) {
  if (
    ![from, to].every(
      (d) =>
        /^\d{4}-\d\d-\d\d$/.test(d) &&
        new Date(d).toISOString().slice(0, 10) === d,
    ) ||
    from > to
  )
    throw Error('Use recording dates only');
  await consent(tools, params);
  const form = await tools.http.get(base + 'search/SearchTypeDocType');
  if (
    /captcha/i.test(form.text()) ||
    !form
      .text()
      .includes('title="T/D - TRUST DEEDS (T)" type="checkbox" value="1475"')
  )
    throw Error('Unknown trust deed search');
  const rows = [];
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += 86400000) {
    const day = new Date(ms),
      date = [
        day.getUTCMonth() + 1,
        day.getUTCDate(),
        day.getUTCFullYear(),
      ].join('/');
    const search = await post(tools, 'search/SearchTypeDocType?Length=6', {
      DocTypes: '1475',
      DocTypesDisplay: '1475',
      'DocTypesDisplay-input': 'T/D - TRUST DEEDS (T)',
      RecordDateFrom: date,
      RecordDateTo: date,
      DateRangeList: ' ',
      ShowAllNames: 'false',
      ShowAllLegals: 'false',
    });
    const $ = tools.cheerio.load(search.text());
    if (
      $('#RecordDateFrom').val() !== date ||
      $('#RecordDateTo').val() !== date ||
      $('#formErrors').text().trim()
    )
      throw Error('Search was not confirmed');
    const grid = await post(tools, 'Search/GridResults?Length=6', {
      page: 1,
      size: 500,
      orderBy: '',
      groupBy: '',
      filter: '',
    });
    const { total, data } = grid.json();
    if (
      !Array.isArray(data) ||
      total !== data.length ||
      total >= 500 ||
      (total &&
        !search
          .text()
          .includes(
            'From Record Date: ' +
              date +
              ', To Record Date: ' +
              date +
              ', Doc Type: T/D',
          ))
    )
      throw Error('Unconfirmed daily results');
    for (const a of data) {
      const stamp = /^\/Date\((\d+)\)\/$/.exec(a.RecordDate);
      const book_page = a.BookPage?.replace(/\s/g, '');
      if (
        !stamp ||
        new Date(Number(stamp[1])).toISOString().slice(0, 10) !== iso(date) ||
        a.DocType !== 'T/D' ||
        a.BookType !== 'T' ||
        !Number.isSafeInteger(a.TransactionItemId) ||
        !/^\d+\/\d+$/.test(book_page)
      )
        throw Error('Unexpected daily trust deed');
      rows.push({
        request_identifier: String(a.TransactionItemId),
        book_page,
        recorded: iso(date),
      });
    }
  }
  if (new Set(rows.map((r) => r.request_identifier)).size !== rows.length)
    throw Error('Duplicate deed');
  return { rows, portal_total: rows.length };
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(input).sort().join() !==
      'book_page,recorded,request_identifier' ||
    Object.values(input).some((v) => typeof v !== 'string') ||
    !/^\d+$/.test(input.request_identifier) ||
    !/^\d+\/\d+$/.test(input.book_page) ||
    !/^\d{4}-\d\d-\d\d$/.test(input.recorded)
  )
    throw Error('Use unchanged trust deed listing');
  await consent(tools, params);
  const id = input.request_identifier;
  const page = await tools.http.get(
    base + 'Details/documentdetails/' + id + '/0/0/0',
  );
  const d = detail(tools.cheerio.load(page.text()));
  if (
    d.id !== id ||
    d.book_page !== input.book_page ||
    d.recorded !== input.recorded ||
    /(?:sessionid|auth_token|csrf|verificationtoken|access_token|document\.cookie)/i.test(
      page.text(),
    )
  )
    throw Error('Conflicting or session-bound deed');
  const pdf = await tools.http.get(base + 'Image/DocumentPdfAllPages/' + id);
  if (pdf.status !== 200 || pdf.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('No recorded deed scan');
  await tools.capture.save('detail', page);
  await tools.capture.save('instrument', pdf);
}
