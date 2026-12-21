const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
function addressOf(site) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|E|W|S|NW|NE|SW|SE) )?([A-Z0-9][A-Z0-9 '.-]*) ([A-Z]+)(?: #([A-Z0-9-]+))?$/.exec(
      site,
    );
  const suffix = 'Dr Ct Ave Ln Blvd St Rd Way Ter Pkwy Trl Pl Loop Cir Hwy'
    .split(' ')
    .find((s) => s.toUpperCase() === m?.[4]);
  if (
    !m ||
    !suffix ||
    /^9{5}/.test(m[1]) ||
    /^[-0]+$/.test(m[5]) ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|TBA|PENDING|UNNAMED|ADDRESS|NO NAME|NO STREET|NO SITUS|NO LOCATION|UNINCORPORATED|N A|NA|UNIT|APT|SUITE|STE|LOT|SPACE|BOX|MULTIPLE|VARIOUS|VACANT|REDACTED|WITHHELD|X{2,})\b/.test(
      site,
    ) ||
    /\b(?:N|E|W|S|NE|NW|SE|SW)\b/.test(m[3])
  )
    throw Error('Ambiguous tax situs');
  return {
    country_code: 'US',
    county_name: 'Mesa',
    state_code: 'CO',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_name: m[3],
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_post_directional_text: null,
    unit_identifier: m[5] || null,
    street_suffix_type: suffix,
    route_number: null,
  };
}
function result(doc, id) {
  const hits = doc('a[href^="account.jsp?account="]');
  const account = hits.attr('href')?.match(/^account\.jsp\?account=(R\d+)$/)?.[1];
  const street = clean(hits.find('td').eq(1).text());
  if (
    hits.length !== 1 ||
    !account ||
    clean(hits.find('font').text()) !== id ||
    clean(hits.closest('tr').children('td').first().text()).replace(/\s/g, '') !==
      'ACCOUNT' + account ||
    !clean(doc('body').text()).includes('ONE ITEM FOUND.')
  )
    throw Error('Expected a single matching tax parcel');
  addressOf(street);
  return { account, street };
}
function summaryOf(doc, id, account, street) {
  const fields = {};
  doc('#taxAccountSummary .hasLabel').each((_, el) => {
    const name = clean(doc(el).children('div').first().text());
    if (!name) return;
    if (Object.hasOwn(fields, name)) throw Error('Ambiguous tax summary');
    fields[name] = clean(doc(el).find('fieldset').text());
  });
  if (
    fields['ACCOUNT ID'] !== account ||
    fields['PARCEL NUMBER'] !== id ||
    fields['SITUS ADDRESS'] !== street
  )
    throw Error('Tax summary parcel or situs mismatch');
  return fields;
}
async function acquireParcel({ input, tools, params }) {
  if (
    !input ||
    Object.keys(params || {}).length ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    typeof input.parcel_id !== 'string' ||
    !/^[1-9]\d{3}-\d{3}-\d{2}-\d{3}$/.test(input.parcel_id)
  )
    throw Error('Expected only parcel_id as a formatted Mesa parcel string');
  const id = input.parcel_id.replaceAll('-', '');
  const base = 'https://appz.mesacounty.us/treasurer/';
  const welcome = await tools.http.get(base + 'treasurerweb/');
  if (
    welcome.status !== 200 ||
    !welcome.text().includes('I Have Read The Above Statement') ||
    !welcome.text().includes('Mesa County')
  )
    throw Error('Unexpected Treasurer disclaimer');
  const login = await tools.http.get(base + 'web/login.jsp');
  if (
    login.status !== 200 ||
    !tools.cheerio.load(login.text())(
      'form[action^="../web/loginPOST.jsp"] input[name="guest"][value="true"]',
    ).length
  )
    throw Error('Public tax search unavailable');
  const post = (path, body) =>
    tools.http.request({
      url: base + path,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
  const start = await post('web/loginPOST.jsp', 'guest=true&submit=');
  if (![200, 302, 303].includes(start.status)) throw Error('Guest search unavailable');
  const redirect = await post('treasurerweb/searchPOST.jsp', 'TaxAParcelID=' + id);
  const next = new URL(redirect.headers.location || '', base + 'treasurerweb/searchPOST.jsp');
  if (
    ![302, 303].includes(redirect.status) ||
    next.origin + next.pathname !== base + 'treasurerweb/searchResults.jsp' ||
    !/^\?searchId=\d+$/.test(next.search)
  )
    throw Error('No parcel results page');
  const search = await tools.http.get(next.href);
  if (search.status !== 200) throw Error('Parcel search HTTP ' + search.status);
  const { account, street } = result(tools.cheerio.load(search.text()), id);
  await tools.capture.save('search', search);
  for (const [key, action] of [
    ['summary', ''],
    ['billing', '&action=billing'],
    ['transactions', '&action=tx'],
  ]) {
    const reply = await tools.http.get(
      base + 'treasurerweb/account.jsp?account=' + account + action,
    );
    if (/jsessionid|csrf|access_token|password|sessionid/i.test(reply.text()))
      throw Error('Unsafe tax response');
    if (reply.status !== 200) throw Error(key + ' HTTP ' + reply.status);
    const doc = tools.cheerio.load(reply.text());
    if (!doc('#accountLinks a[href="../treasurerweb/account.jsp?account=' + account + '"]').length)
      throw Error('Incorrect tax account');
    if (key === 'summary') summaryOf(doc, id, account, street);
    if (key === 'billing' && clean(doc('#middle fieldset').first().text()) !== account)
      throw Error('Billing account mismatch');
    if (key === 'transactions' && !doc('table.account.stripe tbody tr').length)
      throw Error('No tax transactions');
    await tools.capture.save(key, reply);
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
