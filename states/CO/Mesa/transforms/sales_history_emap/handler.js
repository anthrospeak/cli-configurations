import * as cheerio from 'cheerio';
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const valid = (id) => typeof id === 'string' && /^[1-9]\d{3}-\d{3}-\d{2}-\d{3}$/.test(id);
function address(raw) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9 .'/\-]+?)(?: #([A-Z0-9-]+))?, ([A-Z][A-Z '-]*), CO (8\d{4})(?:-(\d{4}))?$/.exec(
      raw,
    );
  if (
    !m ||
    /^9{5}/.test(m[1]) ||
    /^(?:[-0]+)$/.test(m[3]) ||
    /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|UNASSIGNED|UNADDRESSED|NONE|NO SITE|NO SITUS|NO STREET|ADDRESS|VACANT|MULTIPLE|VARIOUS|TBD|TBA|PENDING|REDACTED|WITHHELD|CONFIDENTIAL|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|UNAVAILABLE|NULL|N A|NA|N\/A|PO BOX|P O BOX|LOT|UNIT|APT|STE|SUITE|BLDG|X{2,})\b/.test(
      raw.replaceAll('.', ''),
    )
  )
    throw invalidSourceRecord;
  const words = m[2].split(' '),
    direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const suffix =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres Aly'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1));
  if (suffix) words.pop();
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null;
  if (
    !words.length ||
    words.some((w) => direction.test(w) || !/^([A-Z0-9][A-Z0-9'.-]*|\d+\/\d+)$/.test(w)) ||
    (!suffix && !/^HIGHWAY \d+( AND \d+)?$/.test(m[2]))
  )
    throw Error('Unsupported street format');
  return {
    street_number: m[1],
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix || null,
    street_post_directional_text: null,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: m[4],
    state_code: 'CO',
    postal_code: m[5],
    plus_four_postal_code: m[6] || null,
    county_name: 'Mesa',
    country_code: 'US',
  };
}

const base = 'https://emap.mesacounty.us/assessor_lookup/';
const report = base + 'Assessor_Parcel_Report.aspx';
function identify($, id, account) {
  function field(key) {
    const n = $('[id="lbl_' + key + '"]');
    if (n.length !== 1) throw Error('Missing or repeated ' + key);
    return clean(n.text());
  }
  if (
    !valid(id) ||
    field('ParcelNumber') !== id ||
    !/^R\d{6,}$/.test(account) ||
    field('AccountNumber') !== account ||
    field('MultipleAddress')
  )
    throw invalidSourceRecord;
  const lines =
    field('Location') &&
    $('#lbl_Location')
      .html()
      .split(/<br\s*\/?>/i)
      .map(clean);
  if (lines.length !== 2) throw Error('No unique property address');
  const raw = lines.join(', ');
  return { field, raw, site: address(raw) };
}

function numeric(s) {
  const v = clean(s);
  if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(v)) throw Error('Invalid numeric field');
  return Number(v.replace(/[$,]/g, ''));
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures;
  if (caps.length !== 1 || caps[0].request.method !== 'GET')
    throw Error('Expected one Mesa record');
  const { name, request } = caps[0];
  const data = readRecord(name, request, await readCapture(name));
  const { id, site, legal, url, usage, bldgs, point, zoning } = data;
  let seq = 0;
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++seq, type, from, to });
  async function entity(type, key, fields) {
    await writeJson(key, fields);
    await link(type + '_has_source_http_request', key, 'source_http_request');
  }
  await writeJson('source_http_request', request);
  const prop = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: 'LandParcel',
  };
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural', 'Recreational'].includes(usage))
    prop.property_usage_type = usage;
  if (zoning) prop.zoning = zoning;
  if (bldgs.length) prop.build_status = 'Improved';
  if (bldgs.length === 1) {
    const b = bldgs[0];
    if (+b.units > 0 && Number.isInteger(+b.units)) prop.number_of_units = +b.units;
    if (/^(?:1[789]|20)\d\d$/.test(b.ayb)) prop.property_structure_built_year = +b.ayb;
    if (/^(?:1[789]|20)\d\d$/.test(b.eyb)) prop.property_effective_built_year = +b.eyb;
    if (+b.area >= 10 && Number.isInteger(+b.area)) prop.area_under_air = String(b.area);
  }
  const lot = legal.match(/^LOT (\w+)\b/);
  const block = legal.match(/\bBL(?:OC)?K (\w+)\b/);
  const survey = legal.match(/\bSEC (\d{1,2}) (\d+[NS]) (\d+[EW])\b/);
  const sub = legal.match(/^LOT \w+ (?:BLK \w+ )?(.+? (?:SUBDIVISION|ESTATES))\b/);
  if (sub) prop.subdivision = sub[1];
  await entity('property', 'property', prop);
  await entity('normalized_address', 'normalized_address', site);
  await link('property_has_address', 'property', 'normalized_address');
  await entity('location', 'location', {
    lot: lot?.[1] ?? null,
    block: block?.[1] ?? null,
    section: survey?.[1] ?? null,
    township: survey?.[2] ?? null,
    range: survey?.[3] ?? null,
    ...point,
  });
  await link('property_has_location', 'property', 'location');
  await entity('file', 'file', { name: 'Mesa County parcel ' + id, original_url: url });
  await link('property_has_file', 'property', 'file');
  return { ...data, link, entity };
}

function readRecord(name, request, body) {
  const id = /^parcel-(.+)$/.exec(name)?.[1];
  const q = request.multiValueQueryString;
  if (
    request.url !== report ||
    Object.keys(q || {}).join() !== 'Account' ||
    !Array.isArray(q.Account) ||
    q.Account.length !== 1
  )
    throw Error('Wrong Mesa report request');
  const account = q.Account[0],
    $ = cheerio.load(body);
  const { field, site } = identify($, id, account);
  const point = { latitude: Number(field('Lat')), longitude: Number(field('lon')) };
  if (
    !(
      point.latitude > 38 &&
      point.latitude < 40 &&
      point.longitude < -107 &&
      point.longitude > -110
    )
  )
    throw invalidSourceRecord;
  const bldgs = [];
  $('.bldgAttWrap').each((i, node) => {
    const b = {};
    $(node)
      .find('.bldgattr > div')
      .each((_, row) => {
        const spans = $(row).children('span');
        const label = clean(spans.first().text()).replace(/:$/, '');
        if (spans.length !== 2 || Object.hasOwn(b, label)) throw Error('Ambiguous building field');
        b[label] = clean(spans.last().text());
      });
    bldgs.push({
      ...b,
      units: b.Units,
      ayb: b['Actual Year Built'],
      eyb: b['Effective Year Built'],
      area: clean(b['Heated SQ. FT.']).replaceAll(',', ''),
      beds: b.Bedrooms,
      baths: b.Bathrooms,
      style: b['Arch Desc'],
    });
  });
  const acres = clean($('#gdv_TaxValues_lbl_ApproxAcres b').text()).match(
    /^Approximate Acres: ([\d,.]+)$/,
  )?.[1];
  const mailing = $('#lbl_MailingAddress')
    .html()
    ?.split(/<\/?br\s*\/?>/i)
    .map(clean)
    .join(', ');
  return {
    id,
    site,
    $,
    point,
    bldgs,
    usage: field('PropUseDesc'),
    legal: field('LEGALSUMMARY'),
    url: report + '?Account=' + account,
    owners: [field('OwnerLastFirst'), field('JointOwner')],
    mailing,
    acres: acres ? numeric(acres) : null,
  };
}
function table($, id, columns) {
  const grid = $('[id="' + id + '"]');
  if (!grid.length) return [];
  if (
    grid.length !== 1 ||
    grid
      .find('th')
      .toArray()
      .map((e) => clean($(e).text()))
      .join('|') !== columns
  )
    throw Error('Unexpected columns in ' + id);
  return grid
    .find('tr')
    .has('td')
    .toArray()
    .map((row) => {
      const cells = $(row)
        .children('td')
        .toArray()
        .map((e) => clean($(e).text()));
      if (cells.length !== columns.split('|').length) throw Error('Incomplete ' + id + ' row');
      return { cells, row: $(row) };
    });
}

function transfers({ $, legal }) {
  const rows = table(
    $,
    'gdv_SalesDeeds',
    'Date|Price|Reception Number(Click for Recorded Document)|Document Type',
  );
  const records = [],
    seen = new Set();
  const previous = clean($('#frparcel').text());
  const related = clean($('#lbl_assocpar').text());
  const ambiguous =
    !!(related && related !== 'N/A') ||
    /\b(?:MULTI[- ]?PARCEL|BULK|PACKAGE|OTHER PARCELS)\b/i.test(legal);
  for (const {
    cells: [day, price, ref, type],
    row,
  } of rows) {
    if (!day && ref === 'Search Clerk Records') continue;
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(day);
    if (!m || +m[3] < 1800) throw Error('Invalid conveyance date');
    const iso = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-');
    if (new Date(iso).toISOString().slice(0, 10) !== iso || iso === '1899-12-30')
      throw invalidSourceRecord;
    const href = row.find('a').attr('href');
    const doc = href?.match(/[?&]ClerkFileNumber=([^&]+)/i);
    if (doc && doc[1] !== ref) throw Error('Conflicting reception number');
    if (ref && seen.has(ref)) throw Error('Duplicate instrument');
    seen.add(ref);
    // Court filings, certificates of purchase, easements and affidavits alone do not evidence a transfer.
    const bulk = /\b(?:MULTI[- ]?PARCEL|MULTIPLE PARCELS|BULK|PACKAGE)\b/i.test(row.text());
    const label = type
      .toUpperCase()
      .replace(/\s*\(?(?:MULTI[- ]?PARCEL|MULTIPLE PARCELS|BULK|PACKAGE)\)?$/, '')
      .replace(/[ _]/g, '');
    let kind;
    if (/^(?:WARRANTYDEED|WD)(?:JT|TC)?$/.test(label)) kind = 'Warranty Deed';
    else if (/^(?:SPECIALWARRANTYDEED|SWD)(?:JT|TC)?$/.test(label)) kind = 'Special Warranty Deed';
    else if (/^(?:QUITCLAIMDEED|QCD)(?:JT|TC)?$/.test(label)) kind = 'Quitclaim Deed';
    else if (/^(?:PTDEED|PTD|PUBLICTRUSTEEDEED)$/.test(label)) kind = "Trustee's Deed";
    else if (/^PRD(?:JT|TC)?$/.test(label)) kind = 'Personal Representative Deed';
    else if (
      ![
        'MH',
        'DEED',
        'D',
        'DJT',
        'DTC',
        'GRANTDEED',
        'GD',
        'BARG/SALED',
        'BAR/SD',
        'TAXDEED',
      ].includes(label)
    )
      continue;
    const sale = { ownership_transfer_date: iso };
    const book = /^(\d+)\/(\d+)$/.exec(ref);
    const deed =
      label === 'MH'
        ? null
        : book
          ? { book: book[1], page: book[2] }
          : /^\d+$/.test(ref)
            ? { instrument_number: ref }
            : {};
    if (deed && kind) deed.deed_type = kind;
    // Subdivided accounts inherit predecessor transactions without an allocation or split date.
    // Only the latest sale is considered for price on a parcel with a predecessor.
    if (
      !ambiguous &&
      !bulk &&
      (!previous || previous === 'N/A' || !records.length) &&
      price &&
      numeric(price) > 0 &&
      deed &&
      /^\d+(?:\/\d+)?$/.test(ref)
    )
      sale.purchase_price_amount = numeric(price);
    if (records.length && iso > records.at(-1).sale.ownership_transfer_date)
      throw invalidSourceRecord;
    records.push({ sale, deed: deed && Object.keys(deed).length ? deed : null });
  }
  return records;
}

async function mapPreparedRecord(args) {
  const c = await context(args);
  const rows = transfers(c);
  if (!rows.length) throw invalidSourceRecord;
  // The schema permits only one property and file edge. Every row links to its source.
  for (const [i, { sale }] of rows.entries()) {
    const key = 'sales_history_' + i;
    await c.entity('sales_history', key, sale);
    if (i === 0) {
      await c.link('property_has_sales_history', 'property', key);
      await c.link('sales_history_has_file', key, 'file');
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
