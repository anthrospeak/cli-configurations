const base = 'https://kershawcounty.qpaybill.com/Taxes/';
const pause = () => new Promise((resolve) => setTimeout(resolve, 1350));
async function acquireParcel({ input, params, tools }) {
  const pin = input?.parcel_id;
  if (
    typeof pin !== 'string' ||
    !/^(?!000-00-00-000$)\d{3}-\d{2}-\d{2}-\d{3}[A-Z]?$/.test(pin) ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a Kershaw parcel_id in map number format');
  const url = base + 'TaxesDefaultType4.aspx';
  const start = await tools.http.get(url);
  if (start.status !== 200)
    throw Error('Tax search unavailable: ' + start.status);
  const form = tools.cheerio.load(start.text());
  if (!form('#ctl00_MainContent_ddlCriteriaList option[value="Map"]').length)
    throw Error('Expected public Map Number search');
  const fields = {};
  for (const k of [
    '__VIEWSTATE',
    '__VIEWSTATEGENERATOR',
    '__EVENTVALIDATION',
  ]) {
    fields[k] = form('#' + k).val();
    if (!fields[k]) throw Error('Missing form field');
  }
  for (const [k, v] of Object.entries({
    SearchType: 'radAllSearchButton',
    PaidStatus: 'radAllPaymentsButton',
    ddlYearList: 'All',
    ddlCriteriaList: 'Map',
    txtCriteriaBox: pin,
    btnSearch: 'Search',
  }))
    fields['ctl00$MainContent$' + k] = v;
  await pause();
  const results = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.entries(fields)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  });
  if (results.status !== 200) throw Error('Tax search HTTP ' + results.status);
  const $ = tools.cheerio.load(results.text());
  const rows = $('#ctl00_MainContent_gvSearchResults tr');
  if (rows.length < 2 || !rows.first().text().includes('Identification No.'))
    throw Error('No tax results');
  const receipts = new Map();
  for (let i = 1; i < rows.length; i++) {
    const cells = rows.eq(i).find('td');
    if (cells.length !== 11) throw Error('Unexpected or paginated result');
    if (
      cells.eq(4).text().trim() !== pin ||
      cells.eq(5).text().trim() !== 'RealEstate'
    )
      continue;
    const year = cells.eq(2).text().trim();
    const m = /^TaxesDetailsType4\.aspx\?receiptNo=(\d+)&recID=(\d+)$/.exec(
      cells.eq(9).find('a').attr('href'),
    );
    if (
      !m ||
      m[1] !== cells.eq(0).text().trim() ||
      receipts.has(m[1]) ||
      !/^20\d\d$/.test(year)
    )
      throw Error('Conflicting receipt link');
    receipts.set(m[1], { recID: m[2], year });
  }
  if (!receipts.size) throw Error('No exact real estate map number');
  // Only the public annual detail GETs enter the capture. The search form
  // and its ephemeral ASP.NET fields are used solely for navigation.
  let site = false;
  for (const [receiptNo, { recID, year }] of receipts) {
    await pause();
    const r = await tools.http.request({
      method: 'GET',
      url: base + 'TaxesDetailsType4.aspx',
      multiValueQueryString: { receiptNo: [receiptNo], recID: [recID] },
    });
    if (r.status !== 200) throw Error('Tax detail HTTP ' + r.status);
    const html = r.text();
    if (
      /sessionid|set-cookie|access_token|verificationtoken|client_secret|password|api[_-]?key/i.test(
        html,
      )
    )
      throw Error('Unexpected private fields');
    const page = tools.cheerio.load(html);
    const read = (k) =>
      page('#ctl00_MainContent_lbl' + k)
        .text()
        .trim();
    if (
      read('RecordType') !== 'Real Estate' ||
      read('MapNo') !== pin ||
      read('ReceiptNo') !== receiptNo ||
      read('TaxYr') !== year
    )
      throw Error('Conflicting bill for ' + year);
    if (read('PropAddress')) site = true;
    await tools.capture.save(
      'bill-' + pin.toLowerCase() + '-' + year + '-' + receiptNo,
      r,
    );
  }
  if (!site) throw Error('No property address');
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
