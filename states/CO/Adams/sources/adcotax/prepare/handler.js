// Treasurer EagleWeb guest search. Do not capture the guest session.
async function acquireParcel({ input, tools, params = {} }) {
  if (
    Object.keys(params).length ||
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[A-Z0-9]{13}$/.test(input.parcel_id)
  )
    throw Error('Expected only a 13-character Adams parcel_id as text');
  const id = input.parcel_id;
  const base = 'https://www.adcotax.com/treasurer/';
  const login = await tools.http.get(base + 'web/login.jsp');
  if (
    login.status !== 200 ||
    !tools.cheerio.load(login.text())('input[name="guest"][value="true"]').length
  )
    throw Error('Public search unavailable');
  const guest = await tools.http.request({
    method: 'POST',
    url: base + 'web/loginPOST.jsp',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'guest=true',
  });
  if (![200, 302, 303].includes(guest.status)) throw Error('Guest search unavailable');
  const lookup = await tools.http.request({
    method: 'POST',
    url: base + 'treasurerweb/searchPOST.jsp',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'TaxAParcelID=' + id,
  });
  const resultUrl = new URL(lookup.headers.location, base + 'treasurerweb/searchPOST.jsp');
  if (
    lookup.status !== 302 ||
    !/^https:\/\/www\.adcotax\.com\/treasurer\/treasurerweb\/searchResults\.jsp\?searchId=\d+$/.test(
      resultUrl.href,
    )
  )
    throw Error('Unexpected search redirect');
  const search = await tools.http.get(resultUrl.href);
  if (search.status !== 200 || /jsessionid=/i.test(search.text()))
    throw Error('Unexpected Treasurer search HTTP ' + search.status);
  const $ = tools.cheerio.load(search.text());
  const result = $('a[href^="account.jsp?account="]');
  const account = result.attr('href')?.match(/^account\.jsp\?account=(R\d+)$/)?.[1];
  if (
    !account ||
    result.length !== 1 ||
    result.find('font').text().trim() !== id ||
    !/One item found\./i.test($.root().text())
  )
    throw Error('Missing or ambiguous tax parcel');
  await tools.capture.save('search', search);
  for (const view of ['summary', 'billing', 'tx']) {
    const url =
      base +
      'treasurerweb/account.jsp?account=' +
      account +
      (view === 'summary' ? '' : '&action=' + view);
    const r = await tools.http.get(url);
    if (
      r.status !== 200 ||
      !r.text().includes('account.jsp?account=' + account + "'") ||
      /jsessionid=/i.test(r.text())
    )
      throw Error('Unexpected account response ' + view + ' HTTP ' + r.status);
    if (view === 'summary') {
      const page = tools.cheerio.load(r.text());
      const parcel = page('.d-table-row')
        .toArray()
        .filter(
          (el) =>
            page(el).children('.label').text().replace(/\s+/g, ' ').trim() === 'Parcel Number',
        );
      if (parcel.length !== 1 || page(parcel[0]).find('fieldset').text().trim() !== id)
        throw Error('Treasurer returned a different parcel');
    }
    await tools.capture.save(view, r);
  }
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
