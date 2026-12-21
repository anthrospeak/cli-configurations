// Sandoval County Treasurer public guest search. No payment or email enrollment.
const base = 'https://etweb.sandovalcountynm.gov/Treasurer/';
const clean = (s) => s.replace(/\s+/g, ' ').trim();
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[1-9]\d{12}$/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id accepted');
  const post = (path, body) =>
    tools.http.request({
      method: 'POST',
      url: base + path,
      body,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
  const welcome = await tools.http.get(base + 'web/');
  if (
    welcome.status !== 200 ||
    !/Sandoval County/i.test(welcome.text()) ||
    !/I Have Read The Above Statement/i.test(welcome.text())
  )
    throw Error('Unexpected public statement');
  const page = await post('web/login.jsp', 'submit=I+Have+Read+The+Above+Statement');
  if (
    page.status !== 200 ||
    !tools.cheerio.load(page.text())('input[name="guest"][value="true"]').length
  )
    throw Error('Public guest entry unavailable');
  const guest = await post('web/loginPOST.jsp', 'guest=true');
  if (guest.status !== 302) throw Error('Guest access unavailable');
  const lookup = await post('treasurerweb/searchPOST.jsp', 'TaxAParcelID=' + input.parcel_id);
  const url = new URL(lookup.headers.location, base + 'treasurerweb/searchPOST.jsp');
  if (
    lookup.status !== 302 ||
    url.origin + url.pathname !== base + 'treasurerweb/searchResults.jsp' ||
    !/^\?searchId=\d+$/.test(url.search)
  )
    throw Error('Unexpected search response');
  async function get(name, path) {
    const reply = await tools.http.get(path);
    if (
      reply.status !== 200 ||
      /jsessionid|csrf|[?&]key=|access_token|AIza|password|sessionid/i.test(reply.text())
    )
      throw Error('Unsafe or unavailable ' + name);
    const $ = tools.cheerio.load(reply.text());
    await tools.capture.save(name, reply);
    return $;
  }
  const $ = await get('search', url.href);
  const links = $('a[href^="account.jsp?account="]');
  const id = links.first().attr('href')?.split('=')[1];
  if (
    !/^R\d+$/.test(id) ||
    links.length !== 2 ||
    clean(links.find('font').text()) !== input.parcel_id ||
    !/One item found\./.test($('.pagebanner').text()) ||
    links.toArray().some((x) => $(x).attr('href') !== 'account.jsp?account=' + id)
  )
    throw Error('No unique matching parcel');
  const path = 'treasurerweb/account.jsp?account=' + id;
  for (const name of ['summary', 'billing', 'tx']) {
    const p = await get(name, base + path + (name === 'summary' ? '' : '&action=' + name));
    if (!p('#accountLinks a[href="../' + path + '"]').length) throw Error('Wrong account');
    if (name === 'summary') {
      const cell = p('#taxAccountSummary td.label').filter(
        (_, x) => clean(p(x).text()) === 'Parcel Number',
      );
      if (cell.length !== 1 || clean(cell.next().text()) !== input.parcel_id)
        throw Error('Wrong parcel');
    }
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
