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
const base = 'https://eaweb.sandovalcountynm.gov/Assessor/taxweb/';
function fields($) {
  const out = {};
  $('.fieldLabel').each((_, e) => {
    const label = text($(e)),
      value = text($(e).nextAll('.field').first());
    if (!label || !value) return;
    check(!out[label] || out[label] === value, 'Conflicting ' + label);
    out[label] = value;
  });
  return out;
}
function situs(site, f, summary) {
  const table = site('h3')
    .filter((_, el) => text(site(el)) === 'Situs Address')
    .next('table.sortableDataTable');
  const lines = table
    .children('tbody')
    .children('tr')
    .filter((_, el) => site(el).children('td').length > 0);
  check(
    table.length === 1 && lines.length && text(table.find('th').first()) === 'House#',
    'Missing situs',
  );
  const streets = lines.toArray().map((el) => {
    const cells = site(el)
      .children('td')
      .toArray()
      .map((x) => text(site(x)).toUpperCase());
    const [num, ext, pre, name, suffix, post, tail, unit] = cells;
    const dir = /^(N|E|S|W|NE|NW|SE|SW)?$/;
    check(
      cells.length === 9 &&
        !ext &&
        !tail &&
        /^[1-9]\d*[A-Z]?$/.test(num) &&
        dir.test(pre) &&
        dir.test(post) &&
        /^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) &&
        /[A-Z]/.test(name) &&
        !/\b(?:UNKNOWN|VACANT|UNNAMED|UNAVAILABLE|UNASSIGNED|NO ADDRESS|NO SITUS|NOT ASSIGNED|NULL|NONE|TBD|NA|UNIT|APT|SUITE|STE)\b/.test(
          name + ' ' + unit,
        ) &&
        /^(AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PASS|PKWY|PL|RD|ST|TER|TRL|WAY)?$/.test(suffix) &&
        (!unit || /^#?[A-Z0-9-]+$/.test(unit)),
      'Ambiguous address',
    );
    return [num, pre, name, suffix, post, unit];
  });
  check(
    streets.every((r) => r.join('|') === streets[0].join('|')),
    'Different situs or unit on parcel',
  );
  const [num, pre, name, suffix, post, unit] = streets[0];
  const city = f.City?.toUpperCase() || null,
    zip = f.ZipCode || '';
  check(
    (!city ||
      (/^[A-Z][A-Z '-]+$/.test(city) && !/^(UNKNOWN|NULL|NONE|TBD|NA|UNASSIGNED)$/.test(city))) &&
      (!zip || /^(?!00000)\d{5}(-\d{4})?$/.test(zip)),
    'Invalid situs locality',
  );
  const parts = summary.html()?.split(/<br\s*\/?>/i);
  const street = streets[0].filter(Boolean).join(' ');
  const locality = [city, zip].filter(Boolean).join(' ');
  const shown = (v) => clean(cheerio.load(v).root().text()).toUpperCase();
  check(
    parts?.length === 2 &&
      shown(parts[0]).split(/,\s*/).length === streets.length &&
      shown(parts[0])
        .split(/,\s*/)
        .every((s) => s === street) &&
      shown(parts[1]).replace(/,\s*\.\.\./g, '') === locality,
    'Search and detail situs disagree',
  );
  return {
    street_number: num,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit.replace(/^#/, '') || null,
    route_number: null,
    city_name: city,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    state_code: 'NM',
    country_code: 'US',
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
  const q = requests.result,
    $ = pages.result,
    site = pages.site;
  const id = /^AllTypes=ALL&docTypeTotal=4&ParcelNumberID=([1-9]\d{12})$/.exec(q?.body)?.[1];
  check(
    id &&
      q.method === 'POST' &&
      q.url === base + 'results.jsp' &&
      site &&
      text($('body')).includes('ParcelNumberID = ' + id + ' Showing 1 result on 1 page'),
    'Invalid parcel query',
  );
  const found = $('a[href^="account.jsp?accountNum="]'),
    account = text(found.first()),
    path = 'account.jsp?accountNum=' + account;
  const f = fields(site),
    cells = found.find('table td');
  check(
    /^R\d+$/.test(account) &&
      f['Account Number'] === account &&
      f['Parcel Number']?.replace(/-/g, '') === id &&
      text(found.find('font b')) === f['Parcel Number'] &&
      found.toArray().every((el) => $(el).attr('href') === path),
    'Account or parcel mismatch',
  );
  const address = situs(site, f, cells.eq(2));
  const legal = text(cells.eq(3)).replace(/^Legal: */, '');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal && !legal.includes('...') ? legal : null,
  };
  const entries = site('#left a.null')
    .toArray()
    .map((e) => ({
      url: site(e).attr('href'),
      label: text(site(e)),
      section: text(site(e).prevAll('b').first()),
    }));
  const expected = { site: entries.find((e) => e.label === 'Account Detail') };
  check(expected.site?.url.startsWith(path + '&doc=' + account + '.'), 'Wrong account detail');

  const transfers = entries.filter((e) => e.section === 'Transfers');
  transfers.forEach((e, i) => (expected['transfer' + i] = e));

  check(
    Object.keys(expected).length === Object.keys(requests).length - 1,
    'Incomplete or unexpected captures',
  );
  const titles = {};
  for (const [key, entry] of Object.entries(expected)) {
    const p = pages[key],
      r = requests[key],
      args = r?.multiValueQueryString,
      doc = args?.doc?.join();
    const heading = p && text(p('h1').last()).split('Account:').pop().trim();
    check(
      p &&
        entry &&
        r.method === 'GET' &&
        r.url === base + 'account.jsp' &&
        args?.accountNum?.join() === account &&
        Object.keys(args).length === 2 &&
        /^[A-Za-z0-9.]+$/.test(doc) &&
        entry.url === path + '&doc=' + doc &&
        heading.split(' ')[0] === account &&
        p('#left a.null[href="' + entry.url + '"]').length === 1,
      'Wrong account page ' + key,
    );
    titles[key] = heading.slice(account.length).trim();
  }
  const sourceFile = (k, title) => file(k, title, base + expected[k].url);
  await emit('property', property, 'result', 'site');
  await emit('normalized_address', address, 'site', 'result');
  await link('property_has_address', 'property', 'normalized_address');
  await emit('location', location(legal), 'result');
  await link('property_has_location', 'property', 'location');
  await sourceFile('site', 'Sandoval County assessor account ' + account);
  // Keep each instrument, even where two rows share a date and hash to one sale.
  const dates = new Map(),
    seen = new Set();
  for (const [i, entry] of transfers.entries()) {
    const key = 'transfer' + i,
      p = pages[key],
      detail = fields(p),
      type = titles[key];
    const no = detail['Reception Number'],
      when = detail['Sale Date'];
    check(no && no === entry.label && !seen.has(no) && type, 'Missing or conflicting reception number');
    seen.add(no);
    const parcelRows = rows(p, 'table.sortableDataTable tr').filter(
      (r) => r.length === 2 && /^R\d+$/.test(r[0]),
    );
    if (detail['Account Number'] || detail['Parcel Number'])
      parcelRows.push([detail['Account Number'], detail['Parcel Number']]);
    check(
      parcelRows.length && parcelRows.every(([a, b]) => a === account && b === id),
      'Transfer parcel mismatch',
    );
    const record = await sourceFile(
      key,
      type +
        ' ' +
        no +
        (detail.Book ? ' book ' + detail.Book : '') +
        (detail.Page ? ' page ' + detail.Page : '') +
        (detail['Document Date'] ? ' dated ' + detail['Document Date'] : ''),
    );

    // The legacy Transfers menu includes mortgage records. Document Date is not Sale Date.
    if (
      !when ||
      !/^(?:WARRANTY DEED|SPECIAL WARRANTY DEED|TRANSFER ON DEATH DEED|QUIT CLAIM DEED|SOLE SEPERATE PROPERTY CONVEYAN|CASH SALE|REAL ESTATE CONTRACT|GRANT DEED|GIFT DEED|TRUSTEE DEED|TAX DEED)$/.test(
        type,
      )
    )
      continue;
    const parts = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(when);
    check(parts && +parts[3] >= 1800, 'Bad sale date');
    const date = [parts[3], parts[1], parts[2]].join('-');
    check(
      new Date(date).toISOString().slice(0, 10) === date &&
        date <= new Date().toISOString().slice(0, 10) &&
        !['1899-12-30', '1900-01-01'].includes(date),
      'Invalid sale date',
    );
    if (!dates.has(date)) dates.set(date, []);
    dates.get(date).push({ key, no, type, detail, record });
  }
  let index = 0;
  for (const date of [...dates.keys()].sort().reverse()) {
    const records = dates.get(date),
      sale = 'sales_history_' + ++index;
    await emit(sale, { ownership_transfer_date: date }, ...records.map((x) => x.key));
    if (index === 1) {
      await link('property_has_sales_history', 'property', sale);
      if (records.length === 1) await link('sales_history_has_file', sale, records[0].record);
    }
  }
  check(index, 'No dated sales');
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
  const other = new Set(["model#","taxes","values"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
