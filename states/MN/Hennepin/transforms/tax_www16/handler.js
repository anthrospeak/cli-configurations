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
  const authorities = new Map();
  let linkedExemption = false;
  let authorityIndex = 0;
  for (const r of ledger) {
    const { selected, rows, get, name, file, $ } = r;
    const headings = clean($('.drawer__handle').text());
    if (
      !headings.includes('Value and tax summary for taxes payable ' + selected) ||
      !headings.includes('Property information detail for taxes payable ' + selected)
    )
      throw invalidSourceRecord;
    function sum(label) {
      const fields = rows.get(label + ':');
      if (!fields) throw Error('Missing ' + label);
      const values = fields.filter(Boolean).map(money);
      return values.length ? values.reduce((a, b) => a + b) : null;
    }
    const land = sum('Land market'),
      building = sum('Building market'),
      machinery = sum('Machinery market');
    const total = sum('Total market'),
      taxable = money(get('Taxable market value'));
    const bill = money(get('Total Tax')),
      net = money(get('Net tax'));
    const cents = (n) => Math.round(n * 100);
    if (
      [total, taxable, bill, net].includes(null) ||
      total !== money(get('Estimated market value')) ||
      land + building + machinery !== total ||
      cents(net) +
        cents(money(get('Special assessments'))) +
        cents(money(get('Solid waste fee'))) !==
        cents(bill)
    )
      throw invalidSourceRecord;
    const tax = {
      tax_year: Number(selected),
      property_market_value_amount: total,
      property_taxable_value_amount: taxable,
      property_land_amount: land,
      property_building_amount: building,
      yearly_tax_amount: bill,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    };
    const homestead = sum('Homestead market value exclusion');
    const veteran = sum('Veterans exclusion');
    if (homestead || veteran) {
      if (homestead + veteran === total - taxable)
        tax.property_exemption_amount = homestead + veteran;
    }
    const key = await add('tax', tax, [name], 'tax_' + selected);
    await link('property_has_tax', 'property', key);
    await link('tax_has_file', key, file);
    for (const [kind, amount] of [
      ['Homestead', homestead],
      ['Wid/Vet/Dis', veteran],
    ]) {
      if (!amount) continue;
      const ex = await add(
        'tax_exemption',
        {
          tax_year: tax.tax_year,
          exemption_type: kind,
          exemption_value: amount,
          taxable_value_amount: taxable,
        },
        [name],
        'tax_exemption_' + selected + '_' + kind.slice(0, 3).toLowerCase(),
      );
      // The group allows only one direct exemption edge. Keep source links on every year.
      if (!linkedExemption && !(homestead && veteran)) {
        await link('tax_has_exemptions', key, ex);
        linkedExemption = true;
      }
    }
    // Current itemization is separate from the historical totals.
    const itemized = $('#idPanel .cell1').toArray();
    if (!itemized.length || net <= 10) continue;
    let subtotal = 0;
    for (const el of itemized) {
      const label = clean($(el).text());
      const amount = money(clean($(el).next('.cell3').text()));
      if (!label || amount === null) throw invalidSourceRecord;
      subtotal += cents(amount);
      const category =
        label === 'Hennepin County'
          ? 'County'
          : /^(City|Town) of /.test(label)
            ? 'Municipal'
            : /Regional Rail Authority$/.test(label)
              ? 'Transit Authority'
              : null;
      if (!category) continue;
      if (!authorities.has(label)) authorities.set(label, { category, sources: [], taxes: [] });
      const authority = authorities.get(label);
      authority.sources.push(name);
      authority.taxes.push(key);
    }
    for (const el of $('#idPanel .cell2').toArray()) {
      const label = clean($(el).text());
      const category = /Watershed$|Water Maintenance Organization$/.test(label)
        ? 'Water District'
        : /^(Metropolitan Council|Metropolitan Mosquito Control District)$/.test(label)
          ? 'Special District'
          : null;
      if (!category) continue;
      if (!authorities.has(label)) authorities.set(label, { category, sources: [], taxes: [] });
      const a = authorities.get(label);
      if (!a.sources.includes(name)) a.sources.push(name);
    }
    if (subtotal !== cents(net)) throw Error('Net tax itemization mismatch');
  }
  for (const [label, a] of authorities) {
    const id = await add(
      'tax_authority',
      { authority_name: label, authority_category: a.category, authority_account_identifier: null },
      a.sources,
      'tax_authority_' + ++authorityIndex,
    );
    if (a.category === 'County') {
      await link('property_has_tax_authority', 'property', id);
      await link('tax_has_authority', a.taxes[0], id);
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
