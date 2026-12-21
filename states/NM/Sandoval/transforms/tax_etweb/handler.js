import * as cheerio from 'cheerio';
const clean = (s) =>
  String(s ?? '')
    .replace(/[\s�]+/g, ' ')
    .trim();
const text = (node) => clean(node.text());
function check(valid, message) {
  if (!valid) throw Error(message);
}
function rows($, selector) {
  return $(selector)
    .toArray()
    .map((r) =>
      $(r)
        .children('td,th')
        .toArray()
        .map((t) => text($(t))),
    );
}
function location(legal) {
  const part = (label) =>
    new RegExp('(?:^| )' + label + ': ([A-Z0-9-]+)(?= |$)', 'i').exec(legal)?.[1] || null;
  return {
    section: part('S'),
    township: part('T'),
    range: part('R'),
    block: part('Block'),
    lot: part('Lot'),
  };
}
function number(value) {
  const m = /^(\()?\$?(\d+(?:,\d{3})*(?:\.\d+)?)(\))?$/.exec(value);
  check(m && !!m[1] === !!m[3], 'Invalid amount ' + value);
  return Number(m[2].replace(/,/g, '')) * (m[1] ? -1 : 1);
}
function tax(year) {
  check(/^(19|20)\d\d$/.test(year), 'Invalid tax year');
  return {
    tax_year: Number(year),
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
}
function street(line) {
  const m =
    /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|N|S|W|E) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PASS|PKWY|PL|RD|ST|TER|TRL|WAY)(?: (NE|NW|SE|SW|N|S|E|W))?(?: (?:#|APT |UNIT |SUITE |STE )([A-Z0-9-]+))?$/.exec(
      line,
    );
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|VACANT|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNAVAILABLE|UNDETERMINED|TBD|NULL|NONE|NA|LOT|BOX|SPACE|TRLR)\b/.test(
      line,
    ) ||
    /\b(?:UNIT|SUITE|APT|STE)\b/.test(m[3])
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    country_code: 'US',
    state_code: 'NM',
    county_name: 'Sandoval',
  };
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const pages = {},
    requests = {};
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  for (const { name, request } of input.captures.captures) {
    check(/^[a-z]+\d*$/.test(name) && !requests[name], 'Duplicate or invalid capture');
    requests[name] = request;
    const bytes = readCaptureBytes(name);
    let body = '';
    for (let i = 0; i < bytes.length; i += 4096)
      body += String.fromCharCode(...bytes.slice(i, i + 4096));
    check(
      !/jsessionid|csrf|[?&]key=|access_token|AIza|password|sessionid/i.test(body),
      'Unsafe capture',
    );
    pages[name] = cheerio.load(body);
    const src = 'source_http_request_' + name;
    await writeJson(src, request);
    await link('source_http_request_has_source_document', src, input.capture_documents[name]);
  }
  async function emit(name, value, ...keys) {
    await writeJson(name, value);
    for (const k of new Set(keys)) {
      check(requests[k], 'Missing ' + k);
      await link(
        name.replace(/_\d+$/, '') + '_has_source_http_request',
        name,
        'source_http_request_' + k,
      );
    }
  }
  let serial = 0;
  async function file(key, label, url) {
    const name = 'file_' + ++serial;
    await emit(name, { name: label, original_url: url }, key);
    await link('property_has_file', 'property', name);
    return name;
  }
  const base = 'https://etweb.sandovalcountynm.gov/Treasurer/treasurerweb/';
  const $ = pages.search,
    search = requests.search;
  check(
    Object.keys(requests).length === 4 &&
      search?.method === 'GET' &&
      search.url === base + 'searchResults.jsp' &&
      /^\d+$/.test(search.multiValueQueryString?.searchId?.join()) &&
      Object.keys(search.multiValueQueryString).length === 1 &&
      text($('.pagebanner').first()) === 'One item found.',
    'Expected one Treasurer search result',
  );
  const links = $('a[href^="account.jsp?account="]'),
    account = links.first().attr('href')?.split('=')[1];
  const path = 'account.jsp?account=' + account,
    id = text(links.find('font'));
  check(
    links.length === 2 &&
      /^R\d+$/.test(account) &&
      /^[1-9]\d{12}$/.test(id) &&
      links.toArray().every((el) => $(el).attr('href') === path) &&
      text(links.first()).replace(/^ACCOUNT\s*/, '') === account,
    'Account or parcel mismatch',
  );
  const files = {};
  for (const k of ['summary', 'billing', 'tx']) {
    const p = pages[k],
      r = requests[k],
      args = r?.multiValueQueryString;
    check(
      r?.method === 'GET' &&
        r.url === base + 'account.jsp' &&
        args?.account?.join() === account &&
        (k === 'summary'
          ? Object.keys(args).length === 1
          : args.action?.join() === k && Object.keys(args).length === 2) &&
        p('#accountLinks a[href="../treasurerweb/' + path + '"]').length === 1 &&
        p('#accountLinks a[href*="account.jsp?account="]')
          .toArray()
          .every((x) => p(x).attr('href').split('&')[0] === '../treasurerweb/' + path),
      'Wrong Treasurer page ' + k,
    );
  }
  function field(p, label) {
    const cells = p('tr.hasLabel td.label').filter((_, x) => text(p(x)) === label);
    check(cells.length === 1, 'Missing or repeated ' + label);
    return text(cells.next());
  }
  const summary = pages.summary,
    billing = pages.billing;
  check(
    field(summary, 'Account Id') === account &&
      field(summary, 'Parcel Number') === id &&
      field(billing, 'Account Number') === account,
    'Account detail mismatch',
  );
  const sites = field(summary, 'Situs Address').toUpperCase().split(/,\s*/);
  check(new Set(sites).size === 1, 'Conflicting streets or units');
  const address = street(sites[0]);
  const resultSitus = text(links.find('table td').eq(1)).toUpperCase();
  check(!resultSitus || resultSitus.split(/,\s*/).every((s) => s === sites[0]), 'Search situs mismatch');
  const legal = field(summary, 'Legal').replace(/^Legal: */, '');
  const subdivision = /\bSubd: (.+?)(?= (?:Lot|Block|Tract|Unit):|$)/.exec(legal)?.[1];
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
    subdivision,
  };
  await emit('property', property, 'summary', 'search');
  await emit('normalized_address', address, 'summary');
  await link('property_has_address', 'property', 'normalized_address');
  await emit('location', location(legal), 'summary');
  await link('property_has_location', 'property', 'location');
  for (const k of ['summary', 'billing', 'tx'])
    files[k] = await file(
      k,
      'Sandoval County Treasurer ' + account + ' ' + k,
      base + path + (k === 'summary' ? '' : '&action=' + k),
    );
  const years = new Map(),
    seen = new Set();
  const transactions = rows(pages.tx, 'table.account tr');
  check(
    transactions.some((r) => r.join('|') === 'Tax Year|Type|Effective Date|Amount|Balance'),
    'No tax transactions',
  );
  for (const [year, type, date, value] of transactions) {
    if (!/^\d{4}$/.test(year) || !/^Tax\b/.test(type)) continue;
    if (type === 'Tax Payment') continue;
    check(
      ['Tax', 'Tax Adjustment'].includes(type) && /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(date),
      'Unrecognized tax entry',
    );
    if (type === 'Tax') {
      check(!seen.has(year), 'Duplicate annual tax charge');
      seen.add(year);
    }
    const item = years.get(year) || tax(year);
    item.yearly_tax_amount = Math.round(((item.yearly_tax_amount || 0) + number(value)) * 100) / 100;
    years.set(year, item);
  }
  const bill = rows(billing, 'table.account tr'),
    values = rows(summary, '#taxAccountValueSummary tr');
  function one(table, pattern) {
    const list = table.filter((r) => pattern.test(r[0]));
    check(list.length === 1, 'Missing or duplicate ' + pattern);
    return list[0];
  }
  const gross = one(bill, /^Taxes Billed \d{4}$/),
    year = gross[0].slice(-4),
    current = years.get(year);
  check(
    current && text(billing('h2')).includes('Tax Billed at ' + year + ' Rates'),
    'Billing year mismatch',
  );
  const net = one(values, /^Taxes$/);
  const reduction = values.some((r) => r[0] === 'Total Exemptions')
    ? number(one(values, /^Total Exemptions$/)[2])
    : 0;
  check(
    number(net[2]) === current.yearly_tax_amount &&
      Math.round((number(gross.at(-1)) + reduction) * 100) ===
        Math.round(current.yearly_tax_amount * 100),
    'Billing vs transaction conflict',
  );
  current.millage_rate = number(gross[2]);
  const total = one(bill, /^Total$/),
    published = one(values, /^Total Value$/);
  current.property_market_value_amount = number(total[2]);
  current.property_assessed_value_amount = number(total[3]);
  check(
    current.millage_rate === number(values[1][2]) &&
      number(published[1]) === current.property_market_value_amount &&
      number(published[2]) === current.property_assessed_value_amount,
    'Assessment conflict',
  );
  const parts = bill.filter((r) => r[1] === 'Standard' && r[0] !== 'Total');
  for (const r of parts) {
    const key = /\bLAND$/.test(r[0])
      ? 'property_land_amount'
      : /\bIMPROVEMENT$/.test(r[0])
        ? 'property_building_amount'
        : null;
    check(key && current[key] == null, 'Unexpected billing components');
    current[key] = number(r[2]);
  }
  check(
    (current.property_building_amount || 0) + (current.property_land_amount || 0) ===
      current.property_market_value_amount &&
      parts.reduce((s, r) => s + number(r[3]), 0) === current.property_assessed_value_amount,
    'Missing assessment components',
  );
  for (const part of parts) {
    const summaryParts = values.filter((r) => r[0].split(' - ')[0] === part[0]);
    check(
      summaryParts.length === 1 &&
        number(summaryParts[0][1]) === number(part[2]) &&
        number(summaryParts[0][2]) === number(part[3]),
      'Conflicting billing components',
    );
  }
  const start = values.findIndex((r) => r[0] === 'Value Exemption');
  if (start >= 0) {
    const end = values.indexOf(published);
    check(end > start + 1, 'Invalid exemption table');
    const amounts = values.slice(start + 1, end).map((r) => {
      check(r[2].startsWith('-'), 'Unexpected exemption sign');
      return number(r[2].slice(1));
    });
    current.property_exemption_amount = amounts.reduce((s, v) => s + v, 0);
    const exemptRows = bill.slice(
      bill.findIndex((r) => r[0] === 'Value Exemption') + 1,
      bill.indexOf(total),
    );
    check(
      exemptRows.length &&
        exemptRows.every((r) => r[3]?.startsWith('(')) &&
        exemptRows.reduce((s, r) => s - number(r[3]), 0) === current.property_exemption_amount,
      'Conflicting value exemptions',
    );
    current.property_taxable_value_amount =
      current.property_assessed_value_amount - current.property_exemption_amount;
  }
  let seq = 0;
  for (const [y, item] of years) {
    check(seen.has(y) && item.yearly_tax_amount >= 0, 'Adjustment without charge');
    const key = 'tax_' + ++seq,
      sources = item === current ? ['tx', 'billing', 'summary'] : ['tx'];
    await emit(key, item, ...sources);
    await link('property_has_tax', 'property', key);
    for (const k of sources) await link('tax_has_file', key, files[k]);
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
