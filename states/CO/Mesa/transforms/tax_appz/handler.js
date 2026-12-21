import * as cheerio from 'cheerio';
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return fields;
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const expected = ['search', 'summary', 'billing', 'transactions'];
  if (
    captures.length !== expected.length ||
    expected.some((name) => !captures.some((c) => c.name === name && c.request?.method === 'GET'))
  )
    throw invalidSourceRecord;
  const requests = {};
  let serial = 0;
  for (const capture of captures) {
    const key = 'source_http_request_' + ++serial;
    requests[capture.name] = key;
    await writeJson(key, capture.request);
  }
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  }
  async function add(type, name, data, ...sources) {
    await writeJson(name, data);
    for (const key of sources) await link(type + '_has_source_http_request', name, requests[key]);
  }
  const base = 'https://appz.mesacounty.us/treasurer/treasurerweb/';
  const site = base + 'account.jsp';
  const search = cheerio.load(await readCapture('search'));
  const id = clean(search('a[href^="account.jsp?account="] font').text());
  const { account, street } = result(search, id);
  const req = captures.find((c) => c.name === 'search')?.request;
  if (
    !/^(?!0{12})\d{12}$/.test(id) ||
    req?.url !== base + 'searchResults.jsp' ||
    !/^\d+$/.test(req.multiValueQueryString?.searchId?.join()) ||
    [input.captures.request_identifier, input.parcel_id, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id && x !== id.replace(/^(\d{4})(\d{3})(\d{2})(\d{3})$/, '$1-$2-$3-$4'),
    )
  )
    throw invalidSourceRecord;
  const docs = {};
  const paths = { summary: '', transactions: 'tx', billing: 'billing' };
  for (const [name, action] of Object.entries(paths)) {
    const request = captures.find((c) => c.name === name)?.request;
    const doc = cheerio.load(await readCapture(name));
    const accounts = doc('#accountLinks a[href^="../treasurerweb/account.jsp?account="]')
      .toArray()
      .map((el) => doc(el).attr('href').split('&')[0]);
    if (
      request?.url !== site ||
      request.multiValueQueryString.account?.join() !== account ||
      (request.multiValueQueryString.action?.join() ?? '') !== action ||
      !accounts.length ||
      accounts.some((url) => url !== '../treasurerweb/account.jsp?account=' + account)
    )
      throw invalidSourceRecord;
    docs[name] = doc;
  }
  const { summary: $, transactions: tx, billing } = docs;
  const fields = summaryOf($, id, account, street);
  if (clean(billing('#middle fieldset').first().text()) !== account)
    throw Error('Billing account mismatch');
  const legal = fields.LEGAL || null;
  const survey = legal?.match(/\bSEC (\d{1,2}) (\d+[NS]) (\d+[EW])\b/);
  const lot = legal?.match(/\b(?:LOT|L)\s*(\d+[A-Z]?)\b/)?.[1] ?? null;
  const block = legal?.match(/\b(?:BLOCK|BLK)\s*(\d+[A-Z]?)\b/)?.[1] ?? null;

  await add(
    'location',
    'location',
    {
      lot,
      block,
      township: survey?.[2] ?? null,
      range: survey?.[3] ?? null,
      section: survey?.[1] ?? null,
    },
    'summary',
  );
  await add('normalized_address', 'normalized_address', addressOf(street), 'search', 'summary');
  const property = {
    parcel_identifier: id.replace(/^(\d{4})(\d{3})(\d{2})(\d{3})$/, '$1-$2-$3-$4'),
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  if (/SINGLE FAMILY RESIDENTIAL/.test(clean($('#taxAccountValueSummary').text())))
    property.property_usage_type = 'Residential';
  await add('property', 'property', property, 'search', 'summary');
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');
  for (const [name, action] of Object.entries(paths)) {
    const url = site + '?account=' + account + (action ? '&action=' + action : '');
    await add(
      'file',
      'file_' + name,
      { name: 'Mesa tax ' + name + ' ' + account, original_url: url },
      name,
    );
    await link('property_has_file', 'property', 'file_' + name);
  }
  const rows = (doc, selector) =>
    doc(selector)
      .toArray()
      .map((el) =>
        doc(el)
          .children('td,th')
          .toArray()
          .map((td) => clean(doc(td).text())),
      );
  function amount(text) {
    if (
      !/^\(?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?\)?$/.test(text ?? '') ||
      text.startsWith('(') !== text.endsWith(')')
    )
      throw Error('Invalid tax amount');
    return Number(text.replace(/[()$,]/g, '')) * (text.startsWith('(') ? -1 : 1);
  }
  const values = rows($, '#taxAccountValueSummary tr');
  const table = rows(tx, 'table.account.stripe tbody tr');
  if (
    rows(tx, 'table.account.stripe thead tr')[0]?.join() !==
      'TAX YEAR,TYPE,EFFECTIVE DATE,AMOUNT,BALANCE' ||
    !table.length
  )
    throw invalidSourceRecord;
  const years = new Map();
  for (const row of table) {
    if (row.length !== 5) throw invalidSourceRecord;
    const [year, type, , charge] = row;
    if (!/^(?:19|20)\d{2}$/.test(year)) throw invalidSourceRecord;
    // The tax entity describes the annual charge. Payments and refunds
    // change the outstanding balance, not the levy.
    if (type === 'TAX' || type === 'TAX ADJUSTMENT') {
      const x = years.get(+year) ?? { cents: 0, hasBill: false };
      x.cents += Math.round(amount(charge) * 100);
      if (x.hasBill && type === 'TAX') throw invalidSourceRecord;
      x.hasBill ||= type === 'TAX';
      years.set(+year, x);
    }
  }
  const current = Math.max(...years.keys());
  // Special assessments and penalties are outside the ad valorem tax.
  const total = values
    .filter((r) => /^TAXES \((NON-)?SCHOOL\)$/.test(r[0]))
    .reduce((sum, r) => sum + Math.round(amount(r.at(-1)) * 100), 0);
  if (!years.size || total !== years.get(current).cents)
    throw invalidSourceRecord;
  const school = values.find((r) => r[0] === 'TOTAL VALUE (SCHOOL)'),
    local = values.find((r) => r[0] === 'TOTAL VALUE (NON-SCHOOL)');
  const levy = (type) => amount(values.find((r) => r[1] === type)?.[2]);
  const land = values.find((r) => /\bLAND\s*-/.test(r[0])),
    bldg = values.find((r) => /\bIMPROVED\s*-/.test(r[0]));
  const assessed = {
    property_market_value_amount: amount(local[1]),
    property_assessed_value_amount: amount(local[2]),
    county_taxable_value_amount: amount(local[2]),
    school_taxable_value_amount: amount(school[2]),
    millage_rate: Number((levy('SCHOOL') + levy('NON-SCHOOL')).toFixed(7)),
  };
  if (land && bldg && amount(land[1]) + amount(bldg[1]) === assessed.property_market_value_amount) {
    assessed.property_land_amount = amount(land[1]);
    assessed.property_building_amount = amount(bldg[1]);
  }
  const area = clean(billing('#middle fieldset').eq(1).text());
  const rates = rows(billing, 'table.account tr');
  const start = rates.findIndex((r) => r.join() === 'AUTHORITY,AUTHORITY ID,TYPE,MILL LEVY,AMOUNT');
  const end = rates.findIndex((r, i) => i > start && r[0] === 'TAXES BILLED ' + current);
  const authorities = rates.slice(start + 1, end);
  if (
    start < 0 ||
    end <= start + 1 ||
    !area ||
    !values.some((r) => r[0] === area) ||
    !billing('h2')
      .toArray()
      .some((el) => clean(billing(el).text()) === 'TAX BILLED AT ' + current + ' RATES') ||
    amount(rates[end][3]) !== assessed.millage_rate ||
    Math.round(amount(rates[end][4]) * 100) !== total ||
    new Set(authorities.map((r) => r[1])).size !== authorities.length ||
    authorities.some(
      ([name, code, kind]) =>
        !name || !/^[A-Z0-9_-]+$/.test(code) || !['SCHOOL', 'NON-SCHOOL'].includes(kind),
    )
  )
    throw invalidSourceRecord;
  for (const kind of ['SCHOOL', 'NON-SCHOOL']) {
    const totals = rates.filter((r) => r[0] === 'TOTAL' && r[1] === kind);
    const valuation = kind === 'SCHOOL' ? school : local;
    if (
      totals.length !== 1 ||
      amount(totals[0][2]) !== amount(valuation[1]) ||
      amount(totals[0][3]) !== amount(valuation[2])
    )
      throw invalidSourceRecord;
    const group = authorities.filter((r) => r[2] === kind);
    const sum = group.reduce((sum, r) => sum + Math.round(amount(r[4]) * 100), 0);
    const rate = group.reduce((sum, r) => sum + amount(r[3].replace(/\*$/, '')), 0);
    // Individual authority lines round separately. Require exact agreement of both
    // printed subtotals, the bill and the transaction amount before allowing a cent.
    const subtotal = Math.round(
      amount(values.find((r) => r[0] === 'TAXES (' + kind + ')')[2]) * 100,
    );
    const printed = rates.filter((r) => r[0] === '' && r[2] === kind);
    if (
      !group.length ||
      printed.length !== 1 ||
      Math.round(amount(printed[0][4]) * 100) !== subtotal ||
      Math.abs(sum - subtotal) > 1 ||
      Number(rate.toFixed(7)) !== levy(kind)
    )
      throw invalidSourceRecord;
  }
  function category(name) {
    if (/^COUNTY\b/.test(name)) return 'County';
    if (/^(CITY|TOWN) OF /.test(name)) return 'Municipal';
    if (/^SCHOOL DIST/.test(name)) return 'School District';
    if (/\bWATER\b/.test(name)) return 'Water District';
    if (/\bFIRE\b/.test(name)) return 'Fire District';
    if (/\bLIBRARY\b/.test(name)) return 'Library District';
    if (/\bJUNIOR COLLEGE\b/.test(name)) return 'Community College District';
    if (/\b(METRO|CONSERVATION)\b/.test(name)) return 'Special District';
    return null;
  }
  // Municipalities, colleges and other non-school districts use the
  // non-school base in this two-basis treasurer summary.
  const kinds = authorities.map(([name]) => category(name));
  if (authorities.filter(([name]) => name === 'COUNTY GENERAL FUND').length !== 1)
    throw invalidSourceRecord;
  if (kinds.includes('Municipal')) assessed.city_taxable_value_amount = amount(local[2]);
  if (kinds.includes('Community College District'))
    assessed.college_taxable_value_amount = amount(local[2]);
  if (
    kinds.some((k) =>
      ['Special District', 'Fire District', 'Water District', 'Library District'].includes(k),
    )
  )
    assessed.special_district_taxable_value_amount = amount(local[2]);
  for (const [year, bill] of years) {
    if (!bill.hasBill || bill.cents < 0) throw invalidSourceRecord;
    const name = 'tax_' + year;
    const data = {
      tax_year: year,
      yearly_tax_amount: bill.cents / 100,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: null,
    };
    if (year === current) Object.assign(data, assessed);
    await add(
      'tax',
      name,
      data,
      'transactions',
      ...(year === current ? ['summary', 'billing'] : []),
    );
    await link('property_has_tax', 'property', name);
    await link('tax_has_file', name, 'file_transactions');
    if (year === current) {
      await link('tax_has_file', name, 'file_summary');
      await link('tax_has_file', name, 'file_billing');
    }
  }
  // The schema allows one direct authority per property and tax.
  // Preserve the district membership evidence for every other authority.
  for (const [name, code] of authorities) {
    const key = 'tax_authority_' + ++serial;
    const kind = category(name);
    await add(
      'tax_authority',
      key,
      { authority_name: name, authority_account_identifier: code, authority_category: kind },
      'billing',
    );
    if (name === 'COUNTY GENERAL FUND') {
      await link('property_has_tax_authority', 'property', key);
      await link('tax_has_authority', 'tax_' + current, key);
    }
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
