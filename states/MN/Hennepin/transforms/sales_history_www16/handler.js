import * as cheerio from 'cheerio';
const url = 'https://www16.co.hennepin.mn.us/pins/pidresult.jsp';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function page($, pid, year) {
  const rows = new Map();
  $('.row').each((_, el) => {
    const cols = $(el).children('.col');
    if (cols.length < 2) return;
    const label = clean(cols.first().text());
    if (!label.endsWith(':')) return;
    if (rows.has(label)) throw invalidSourceRecord;
    rows.set(
      label,
      cols
        .slice(1)
        .toArray()
        .map((c) => clean($(c).clone().find('a').remove().end().text())),
    );
  });
  function get(label) {
    const row = rows.get(label + ':');
    if (!row) throw invalidSourceRecord;
    return row[0];
  }
  const years = $('select#year option')
    .toArray()
    .map((el) => clean($(el).text()));
  const selected = clean($('select#year option[selected]').text());
  if (
    !/^\d{13}$/.test(pid) ||
    /^0+$/.test(pid) ||
    get('Property ID number') !== pid.replace(/^(..)(...)(..)(..)(....)$/, '$1-$2-$3-$4-$5') ||
    !years.length ||
    years.some((y) => !/^20\d\d$/.test(y)) ||
    new Set(years).size !== years.length ||
    selected !== (year || years[0]) ||
    !years.includes(selected) ||
    clean($('h3.card-title').text()) !== 'Parcel data for taxes payable ' + selected ||
    !get('Address') ||
    !get('Municipality')
  )
    throw invalidSourceRecord;
  return { rows, get, years, selected };
}
function site(line) {
  const raw = clean(line).toUpperCase();
  const placeholder =
    /\b(?:TBD|UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|VACANT|NONE|NULL|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO LOCATION|NOT AVAILABLE|UNADDRESSED|UNDETERMINED|TBA|MULTIPLE|VARIOUS|N A|NA|PENDING|BOX|LOT|TRACT)\b/;
  if (placeholder.test(raw)) throw Error('Placeholder site');
  const m =
    /^([1-9]\d{0,6}) ([A-Z0-9 .'-]+?)(?: (?:# *|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(raw);
  if (!m || (m[3] && /^(?:0+|-+)$/.test(m[3]))) throw Error('Invalid street or unit');
  const words = m[2].replace(/\./g, '').split(' ');
  const dir = /^(N|E|S|W|NE|NW|SE|SW)$/;
  const post = dir.test(words.at(-1)) ? words.pop() : null;
  const suffixes =
    'Ave Blvd Ct Cir Dr Ln Pl Pkwy Rd St Ter Trl Way Rdg Path Hwy Cv Loop Pt Grv Sq Pass Run Xing Walk Gln'.split(
      ' ',
    );
  const token = words.pop();
  const suffix =
    suffixes.find((s) => s.toUpperCase() === token) ||
    {
      LA: 'Ln',
      AV: 'Ave',
      TERR: 'Ter',
      TR: 'Trl',
      AVENUE: 'Ave',
      STREET: 'St',
      DRIVE: 'Dr',
      ROAD: 'Rd',
    }[token];
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null;
  const name = words.join(' ');
  if (
    !suffix ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|SUITE|STE|APT|AND|N|E|S|W|NE|NW|SE|SW|\d+)\b/.test(name) ||
    !/^\w[\w' -]*$/.test(name)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'MN',
    county_name: 'Hennepin',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: m[3] || null,
    route_number: null,
  };
}
async function writer({ input, writeJson, writeRelationship }) {
  let serial = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  const captures = input.captures.captures;
  const sources = new Map();
  for (const { name, request } of captures) {
    if (sources.has(name) || request.method !== 'GET' || !input.capture_documents[name])
      throw Error('Unexpected or missing capture');
    const id = 'source_http_request_' + name;
    sources.set(name, id);
    await writeJson(id, request);
    await link('source_http_request_has_source_document', id, input.capture_documents[name]);
  }
  async function add(type, value, names, key = type) {
    await writeJson(key, value);
    for (const name of names) await link(type + '_has_source_http_request', key, sources.get(name));
    return key;
  }
  return { add, link, captures };
}
function property(pid, classification, subdivision, lot, block, bounds, year) {
  const legal = [lot && 'Lot ' + lot, block && 'Block ' + block, subdivision, bounds]
    .filter(Boolean)
    .join(', ');
  const p = {
    parcel_identifier: pid,
    property_legal_description_text: legal || null,
    property_type:
      {
        TOWNHOUSE: 'Townhouse',
        CONDOMINIUM: 'Condominium',
        DUPLEX: 'Duplex',
        'SINGLE FAMILY': 'SingleFamily',
      }[classification] || 'LandParcel',
  };
  if (
    ['RESIDENTIAL', 'TOWNHOUSE', 'CONDOMINIUM', 'DUPLEX', 'SINGLE FAMILY'].includes(classification)
  )
    p.property_usage_type = 'Residential';
  if (classification === 'COMMERCIAL') p.property_usage_type = 'Commercial';
  if (classification === 'INDUSTRIAL') p.property_usage_type = 'Industrial';
  if (subdivision) p.subdivision = subdivision;
  if (/^(?:1[789]|20)\d\d$/.test(year)) {
    p.property_structure_built_year = Number(year);
    p.build_status = 'Improved';
  }
  return p;
}
function money(s) {
  if (!s) return null;
  if (!/^\$(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d\d)?$/.test(s)) throw Error('Invalid PINS amount ' + s);
  return Number(s.replace(/[$,]/g, ''));
}
async function mapPreparedRecord(ctx) {
  const { add, link, captures } = await writer(ctx);
  const pid = captures[0]?.request.multiValueQueryString.pid[0];
  const ledger = [];
  for (const { name, request } of captures) {
    const q = request.multiValueQueryString;
    const year = ledger.length ? ledger[0].years[ledger.length] : null;
    if (
      request.url !== url ||
      Object.keys(q).sort().join() !== (year ? 'pid,year' : 'pid') ||
      q.pid.length !== 1 ||
      q.pid[0] !== pid ||
      (year && (q.year.length !== 1 || q.year[0] !== year))
    )
      throw invalidSourceRecord;
    const $ = cheerio.load(await ctx.readCapture(name));
    const row = page($, pid, year);
    const { get, selected, years } = row;
    if (name !== 'roll' + selected || (ledger.length && ledger[0].years.join() !== years.join()))
      throw invalidSourceRecord;
    const address = site(get('Address'));
    const legalUnit = /^UNIT (?:NO\.? )?([A-Z0-9-]+)\b/.exec(get('Metes & Bounds'));
    if (legalUnit && legalUnit[1] !== address.unit_identifier)
      throw invalidSourceRecord;
    const town = get('Municipality');
    if (
      !/^[A-Z][A-Z '-]+$/.test(town) ||
      /^(?:UNKNOWN|NONE|NA|NULL|TBD|UNASSIGNED|UNAVAILABLE)$/.test(town)
    )
      throw Error('Invalid municipality');
    address.municipality_name = town;
    if (ledger.length && JSON.stringify(ledger[0].address) !== JSON.stringify(address))
      throw invalidSourceRecord;
    const file = await add(
      'file',
      {
        name: 'Hennepin ' + pid + ' payable ' + selected,
        original_url: url + '?pid=' + pid + (year ? '&year=' + year : ''),
      },
      [name],
      'file_' + selected,
    );
    ledger.push({ ...row, name, file, address, $ });
  }
  if (!ledger.length || ledger.length !== ledger[0].years.length)
    throw invalidSourceRecord;
  const { get, rows, name, address } = ledger[0];
  const keys = ledger.map((x) => x.name);
  const lot = get('Lot') || null,
    block = get('Block') || null;
  const classes = rows.get('Property type:').filter(Boolean);
  await add(
    'property',
    property(
      pid,
      classes.length === 1 ? classes[0] : '',
      get('Addition name'),
      lot,
      block,
      get('Metes & Bounds'),
      get('Construction year'),
    ),
    [name],
  );
  await add('location', { lot, block, section: null, township: null, range: null }, [name]);
  await add('normalized_address', address, keys);
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');
  for (const r of ledger) await link('property_has_file', 'property', r.file);
  // Annual PINS pages are snapshots of the latest reported CRV, not individual deeds.
  const sales = new Map();
  for (const row of ledger) {
    const date = row.get('Sale date'),
      price = money(row.get('Sale price')),
      kind = row.get('Transaction type');
    if (!price && !date) continue;
    if (/\b(?:MULTI(?:PLE)?[- ]?(?:PARCEL|PID|PROPERTY)|BULK SALE|PARCELS|PIDS)\b/i.test(kind))
      throw invalidSourceRecord;
    if (
      !price ||
      !/^(?:January|February|March|April|May|June|July|August|September|October|November|December), (?:19|20)\d\d$/.test(
        date,
      )
    )
      throw invalidSourceRecord;
    const sale = sales.get(date);
    if (sale && (sale.price !== price || sale.kind !== kind))
      throw invalidSourceRecord;
    if (!sale) sales.set(date, { price, kind, rows: [row] });
    else sale.rows.push(row);
  }
  if (!sales.size) throw invalidSourceRecord;
  // Two identical price-only entities would collapse to one CID.
  if (
    new Set([...sales.values()].map((x) => [x.price, /^Probate Deed$/i.test(x.kind)].join()))
      .size !== sales.size
  )
    throw invalidSourceRecord;
  let i = 0;
  for (const s of sales.values()) {
    // Month/year alone does not establish a calendar day.
    const value = { ownership_transfer_date: null, purchase_price_amount: s.price };
    if (/^Probate Deed$/i.test(s.kind)) value.sale_type = 'ProbateSale';
    const key = await add(
      'sales_history',
      value,
      s.rows.map((r) => r.name),
      'sales_history_' + ++i,
    );
    if (i === 1) await link('property_has_sales_history', 'property', key);
    if (i === 1) await link('sales_history_has_file', key, s.rows[0].file);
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
