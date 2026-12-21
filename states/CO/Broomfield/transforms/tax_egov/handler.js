import * as cheerio from 'cheerio';
const base = 'https://egov.broomfield.org/assessor/taxweb/';
const clean = (v) =>
  String(v ?? '')
    .replace(/[\s\u00a0]+/g, ' ')
    .trim();
const text = (nodes) => clean(nodes.text());
function check(ok, message) {
  if (!ok) throw Error(message);
}
function fields($) {
  const f = {};
  $('.fieldLabel').each((_, el) => {
    const key = text($(el)),
      value = text($(el).nextAll('.field').first());
    if (value) {
      check(!f[key] || f[key] === value, 'Conflicting ' + key);
      f[key] = value;
    }
  });
  return f;
}
function rows($, selector) {
  return $(selector)
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((td) => text($(td))),
    );
}
function number(s) {
  check(/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s || ''), 'Invalid number ' + s);
  return Number(s.replace(/[$,]/g, ''));
}
function address([num, dir, name, suffix, unit], city, zip, state = 'CO', county = 'Broomfield') {
  const types = {
    DR: 'Dr',
    WAY: 'Way',
    ST: 'St',
    AVE: 'Ave',
    RD: 'Rd',
    CIR: 'Cir',
    CT: 'Ct',
    BLVD: 'Blvd',
    LN: 'Ln',
    PL: 'Pl',
    PKWY: 'Pkwy',
    TRL: 'Trl',
    LOOP: 'Loop',
    PT: 'Pt',
    RUN: 'Run',
    HWY: 'Hwy',
    TER: 'Ter',
    AV: 'Ave',
    WY: 'Way',
  };
  check(
    /^[1-9]\d*[A-Z]?$/.test(num) &&
      /^(N|S|E|W|NE|NW|SE|SW)?$/.test(dir) &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      (!suffix || types[suffix]) &&
      /^[A-Z][A-Z '-]+$/.test(city || '') &&
      (!unit || /^#?[A-Z0-9-]+$/.test(unit)) &&
      (!zip || /^(?!00000)\d{5}(-\d{4})?$/.test(zip)) &&
      !/\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|NONE|NULL|VACANT|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNAVAILABLE|UNIT|STE|APT|LOT|SUITE)\b/.test(
        [name, city, unit].join(' '),
      ),
    'Missing or ambiguous address',
  );
  return {
    country_code: 'US',
    state_code: state,
    county_name: county || undefined,
    city_name: city,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    street_number: num,
    street_name: name,
    street_suffix_type: types[suffix] || null,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    unit_identifier: unit?.replace(/^#/, '') || null,
    route_number: null,
  };
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const pages = {},
    docs = {},
    requests = {};
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  const source = (k) => 'source_http_request_' + k;
  async function entity(name, data, keys) {
    await writeJson(name, data);
    for (const k of new Set(keys)) {
      check(requests[k], 'Missing page ' + k);
      await link(name.replace(/_\d+$/, '') + '_has_source_http_request', name, source(k));
    }
  }
  for (const { name: k, request: r } of input.captures.captures) {
    check(
      !requests[k] && /^(result|site|detail\d+|owner\d+|transfer\d+|taxes|values|sales)$/.test(k),
      'Unexpected or duplicate capture',
    );
    requests[k] = r;
    // The assessor uses a literal Latin-1 nonbreaking space in account headings.
    const bytes = readCaptureBytes(k);
    let body = '';
    for (let i = 0; i < bytes.length; i += 4096)
      body += String.fromCharCode(...bytes.slice(i, i + 4096));
    check(
      !/jsessionid|csrf|[?&]key=|access_token|AIza|password|sessionid/i.test(body),
      'Unexpected credential in page',
    );
    pages[k] = cheerio.load(body);
    await writeJson(source(k), r);
    await link('source_http_request_has_source_document', source(k), input.capture_documents[k]);
  }
  const q = requests.result;
  const id = /^AllTypes=ALL&docTypeTotal=7&ParcelNumberID=(\d{12})$/.exec(q?.body)?.[1];
  const $ = pages.result,
    site = pages.site;
  check(
    id &&
      q.method === 'POST' &&
      q.url === base + 'results.jsp' &&
      site &&
      text($('body')).includes('ParcelNumberID = ' + id + ' Showing 1 result on 1 page'),
    'Invalid parcel search',
  );
  const found = $('a[href^="account.jsp?accountNum="]'),
    account = text(found.first());
  const path = 'account.jsp?accountNum=' + account;
  const f = fields(site);
  check(
    /^R\d+$/.test(account) &&
      account === f['Account Number'] &&
      found.toArray().every((el) => $(el).attr('href') === path) &&
      text(found.find('font b')) === f['Parcel Number'] &&
      f['Parcel Number'].replace(/-/g, '') === id,
    'Parcel or account mismatch',
  );
  const menu = new Map();
  site('a.null').each((_, el) => {
    const href = site(el).attr('href');
    if (href.startsWith(path + '&doc=')) menu.set(href.split('&doc=')[1], text(site(el)));
  });
  for (const [k, r] of Object.entries(requests)) {
    if (k === 'result') continue;
    const p = pages[k],
      qs = r.multiValueQueryString,
      doc = qs?.doc?.join();
    check(
      r.method === 'GET' &&
        r.url === base + 'account.jsp' &&
        qs?.accountNum?.join() === account &&
        menu.has(doc) &&
        text(p('h1').last()).split(' ')[1] === account &&
        p('a[href$="PARCELNUMBER=' + id + '"]').length === 1 &&
        p('a.null[href="' + path + '&doc=' + doc + '"]').length === 1,
      'Wrong account page ' + k,
    );
    docs[k] = doc;
  }
  check(
    docs.site.startsWith(account + '.') && text(site('h1').last()).endsWith('Real Property Account'),
    'Missing real property page',
  );
  const situs = site('h3')
    .filter((_, el) => text(site(el)) === 'Situs Address')
    .next('table');
  check(
    situs.length === 1 &&
      situs.children('tbody').children('tr').length === 2 &&
      text(situs.find('th')) === 'House#DirStreetDesignationUnit',
    'Expected one structured situs',
  );
  const parts = situs
    .find('tr.tableRow1')
    .children('td')
    .slice(0, 5)
    .toArray()
    .map((el) => text(site(el)));
  const addr = address(parts, f.City, f.ZipCode);
  const normalized = (s) =>
    clean(s)
      .toUpperCase()
      .replace(/\b(?:UNIT|APT|STE)\b|[ #.,]/g, '');
  const cell = found.find('td').eq(2).clone();
  cell.find('br').replaceWith(' ');
  check(
    normalized(text(cell)) === normalized([...parts, f.City, f.ZipCode].join(' ')) &&
      (!f.Unit || normalized(f.Unit) === normalized(parts[4])),
    'Conflicting search and situs address',
  );
  await entity('normalized_address', addr, ['result', 'site']);
  const location = {
    lot: f.Lot || null,
    block: f.Block || null,
    section: f.Section || null,
    township: f.Township || null,
    range: f.Range || null,
  };
  await entity('location', location, ['site']);
  const labels = [
    'Subdivision',
    'Lot',
    'Block',
    'Unit',
    'Tract',
    'Sixteenth',
    'Quarter',
    'Section',
    'Township',
    'Range',
  ];
  const legal = labels
    .filter((k) => f[k])
    .map((k) => k + ': ' + f[k])
    .join(' ');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  };
  if (f.Subdivision) property.subdivision = f.Subdivision;
  const models = Object.keys(docs).filter((k) => k.startsWith('detail'));
  const available = [...menu.keys()].filter((k) => k.startsWith('MOD'));
  check(
    available.length === models.length && models.every((k, i) => docs[k] === available[i]),
    'Incomplete building or land pages',
  );
  const landKey = models.find((k) => menu.get(docs[k]) === 'Land');
  const homeKey = models.find((k) => menu.get(docs[k]) === 'Single Family Residential');
  check(
    models.length === Number(!!landKey) + Number(!!homeKey),
    'Unsupported or ambiguous building model',
  );
  for (const key of models)
    check(
      text(pages[key]('h1').last()) === 'Account: ' + account + ' ' + menu.get(docs[key]),
      'Mismatched detail model',
    );
  const land = landKey ? fields(pages[landKey]) : {},
    home = homeKey ? fields(pages[homeKey]) : {};
  if (land.Zoning) property.zoning = land.Zoning;
  if (homeKey) {
    property.property_type = 'SingleFamily';
    property.property_usage_type = 'Residential';
    if (home['Architectural Style'] === 'TOWNHOUSE') {
      property.property_type = 'Townhouse';
      property.structure_form = 'TownhouseRowhouse';
    }
    if (home['Actual Year Built']) {
      check(/^(18|19|20)\d{2}$/.test(home['Actual Year Built']), 'Invalid year');
      property.property_structure_built_year = Number(home['Actual Year Built']);
      property.build_status = 'Improved';
    }
    if (home['Living Area']) property.livable_floor_area = String(number(home['Living Area']));
    if (home['Actual Area']) property.total_area = String(number(home['Actual Area']));
  }
  await entity('property', property, ['site', ...models]);
  await link('property_has_location', 'property', 'location');
  await link('property_has_address', 'property', 'normalized_address');
  async function file(key, label, index) {
    const name = 'file_' + index;
    await entity(name, { name: label, original_url: base + path + '&doc=' + docs[key] }, [key]);
    await link('property_has_file', 'property', name);
    return name;
  }
  check(docs.taxes === 'TaxDocument' && docs.values === 'AccountValue', 'Tax pages missing');
  const years = new Map();
  function annual(year) {
    check(/^\d{4}$/.test(year), 'Invalid tax year');
    if (!years.has(year))
      years.set(year, {
        tax_year: Number(year),
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      });
    return years.get(year);
  }
  const [head, ...roll] = rows(pages.values, '.iDoc table.tableHtmlLayout > tbody > tr');
  const yearsShown = head.slice(1);
  check(
    head[0] === 'Type' && yearsShown.length && new Set(yearsShown).size === yearsShown.length,
    'Invalid assessment table',
  );
  for (const [i, year] of yearsShown.entries()) {
    const tax = annual(year);
    function amount(key) {
      const matching = roll.filter((r) => r[0] === key);
      check(
        matching.length === 1 && matching[0].length === head.length,
        'Incomplete assessment row ' + key,
      );
      return number(matching[0][i + 1]);
    }
    tax.property_land_amount = amount('Land');
    tax.property_building_amount = amount('Improvement');
    tax.property_market_value_amount = amount('Total School Actual Value');
    tax.property_assessed_value_amount = amount('Total Non-School Assessed Value');
    check(
      tax.property_land_amount + tax.property_building_amount === tax.property_market_value_amount,
      'Actual values disagree',
    );
    for (const group of ['School', 'Non-School']) {
      const total = amount('Total ' + group + ' Assessed Value');
      check(
        total === amount('Improvement Assessed ' + group) + amount('Land Assessed ' + group),
        'Assessed components disagree',
      );
      // Some earlier columns repeat full market value in the School assessment rows.
      if (group === 'School' && total !== tax.property_market_value_amount)
        tax.school_taxable_value_amount = total;
    }
  }
  const [header, ...tx] = rows(pages.taxes, '#TaxAccountDetail tr');
  check(header.join('|') === 'Tax Year|Type|Effective Date|Amount|Balance', 'Tax detail changed');
  for (const [year, type, date, charge] of tx) {
    if (type === 'Tax Payment') continue;
    check(type === 'Tax' && /^\d\d\/\d\d\/\d{4}$/.test(date), 'Unsupported tax adjustment');
    const tax = annual(year);
    check(!Object.hasOwn(tax, 'yearly_tax_amount'), 'Duplicate charge');
    tax.yearly_tax_amount = number(charge);
  }
  const taxFiles = {};
  for (const [key, label] of [
    ['values', 'Assessment history'],
    ['taxes', 'Tax history'],
  ]) {
    taxFiles[key] = await file(key, 'Broomfield ' + label + ' ' + account, key === 'values' ? 1 : 2);
  }
  let ix = 0;
  for (const [year, tax] of years) {
    const keys = [];
    if (yearsShown.includes(year)) keys.push('values');
    if (tax.yearly_tax_amount != null) keys.push('taxes');
    const name = 'tax_' + ++ix;
    await entity(name, tax, keys);
    await link('property_has_tax', 'property', name);
    for (const k of keys) await link('tax_has_file', name, taxFiles[k]);
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["owner#","sales","transfer#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
