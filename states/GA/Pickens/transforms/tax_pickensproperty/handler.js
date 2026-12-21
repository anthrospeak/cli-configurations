const base = 'https://pickensproperty.assurancegov.com/Property/';
const form =
  'PropertySearchYear=0&PropertySearchType=parcel&SearchCriteria.Criteria1=';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!0+$)(?:\d{3,4}[A-Z]?|[A-Z]{2}\d{2})\d{3}(?:\d{2,3}){0,2}[A-Z]?$/.test(
    id,
  );
const compact = (s) => (typeof s === 'string' ? s.replace(/ +/g, '') : '');
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => text(v).toUpperCase();
const session =
  /__RequestVerificationToken|sessionid|access_token|__VIEWSTATE|name=["']password/i;
function line(value) {
  // The annual register alternates between long and short suffixes.
  const suffixes = {
    STREET: 'ST',
    ROAD: 'RD',
    TRAIL: 'TRL',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
    COVE: 'CV',
  };
  return upper(value).replace(
    /\b[A-Z]+(?=(?: [1-9]\d*[A-Z]?)?$)/,
    (end) => suffixes[end] || end,
  );
}
function address(value) {
  const words = line(value).split(' '),
    number = words.shift();
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const suffixes =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'.split(
      ' ',
    );
  const unit =
    /^(?:UNIT|APT|STE|SUITE)$/.test(words.at(-2)) &&
    /^[A-Z0-9][A-Z0-9-]*$/.test(words.at(-1))
      ? words.splice(-2)[1]
      : /^#[A-Z0-9][A-Z0-9-]*$/.test(words.at(-1))
        ? words.pop().slice(1)
        : null;
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const pre = direction.test(words[0]) ? words.shift() : null;
  const type = suffixes.find((s) => upper(s) === words.at(-1));
  if (type) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !type ||
    !/^[A-Z0-9 '-]*[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(UNIT|BLDG|STE|APT|SUITE|UNKNOWN|UNK|UNASSIGNED|TBD|TBA|MISSING|UNNAMED|NA|NOT ASSIGNED|NO NAME|ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX|TEST|VARIOUS|PENDING|NOT AVAILABLE|NO SITE|UNADDRESSED|UNLOCATED|PARCEL|N A|X+)\b/.test(
      name,
    ) ||
    (unit && /^(?:0+|NONE|NA|UNKNOWN|TBD|NULL|UNK|X+)$/.test(unit))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Pickens',
  };
}
function search(html, id) {
  const m = /"data":\{"Data":(\[.*?\]),"Total":(\d+)/.exec(html);
  if (!valid(id) || !m || session.test(html))
    throw invalidSourceRecord;
  const all = JSON.parse(m[1]);
  if (
    !all.length ||
    all.length !== Number(m[2]) ||
    all.some(
      (r) =>
        compact(r.ParcelNumber) !== id ||
        r.ParcelNumberFormatted !== r.ParcelNumber,
    )
  )
    throw invalidSourceRecord;
  // A mobile home can be taxed under its own distinct account at the land PIN.
  const records = all
    .filter((r) => r.PropertyType === 'Real')
    .sort((a, b) => b.tyYEAR - a.tyYEAR);
  const current = records[0],
    statement = records.find((r) => r.BalanceDue === 0);
  if (
    !current ||
    !statement ||
    !Number.isSafeInteger(current.ParcelID) ||
    current.ParcelID <= 0 ||
    !Number.isSafeInteger(statement.ParcelInfoID) ||
    !/^[A-Z0-9]+$/.test(statement.Account) ||
    new Set(records.map((r) => r.tyYEAR)).size !== records.length ||
    new Set(records.map((r) => r.ParcelInfoID)).size !== records.length
  )
    throw Error('Missing settled real property summary or duplicate year');
  const site = address(current.PhysAddress);
  const street = line(current.PhysAddress);
  // Older situs fields can include a trailing designator. Require an
  // explicit matching unit on the current legal description in transform.
  const units = new Set();
  for (const r of records) {
    const prior = line(r.PhysAddress);
    const extra = prior.startsWith(street + ' ')
      ? prior.slice(street.length + 1)
      : '';
    if (!site.unit_identifier && /^[1-9]\d*[A-Z]?$/.test(extra))
      units.add(extra);
    if (
      r.TaxType !== 'REAL' ||
      r.ParcelID !== current.ParcelID ||
      r.ParcelNumber !== current.ParcelNumber ||
      !Number.isFinite(r.BalanceDue) ||
      !Number.isInteger(r.tyYEAR) ||
      r.tyYEAR < 1900 ||
      r.tyYEAR > 2026 ||
      r.tyYEAR !== r.tyYEAR_BILLING ||
      !Number.isFinite(r.TotalTax) ||
      r.TotalTax < 0 ||
      typeof r.BillNum !== 'string' ||
      !/^[A-Z0-9-]+$/.test(r.BillNum) ||
      typeof r.PhysAddress !== 'string' ||
      !Number.isSafeInteger(r.ParcelInfoID) ||
      r.ParcelInfoID <= 0 ||
      (line(r.PhysAddress) !== line(current.PhysAddress) &&
        !(
          r !== current &&
          (!text(r.PhysAddress) ||
            units.has(extra) ||
            (!site.unit_identifier &&
              !site.street_post_directional_text &&
              upper(r.PhysAddress) ===
                line(current.PhysAddress).split(' ').slice(0, -1).join(' ')))
        ))
    )
      throw invalidSourceRecord;
  }
  if (units.size > 1) throw Error('Conflicting unit history');
  return { current, records, statement, site, historicalUnit: [...units][0] };
}
// The same ParcelID and PIN carry through legacy bills with blank locations.
// Their charge breakdowns distinguish taxes from fees included in TotalTax.
function documents({ records, current, statement }) {
  if (line(statement.PhysAddress) !== line(current.PhysAddress))
    throw Error('Inconsistent settled site');
  const bills = records.filter((r) => r.BalanceDue === 0);
  return [
    ['summary', 'Summary', statement],
    ...bills.map((r) => [
      r === statement ? 'taxbill' : 'bill-' + r.tyYEAR,
      'TaxBill',
      r,
    ]),
  ];
}
// Assurance's Summary uses the account as printed. Its TaxBill href
// removes leading zero padding from the account parameter only.
function accountFor(r, page) {
  const account = r.Account.trim();
  return page === 'TaxBill' ? account.replace(/^0+(?=[A-Z0-9])/, '') : account;
}
function queryFor(r, page) {
  if (
    !Number.isSafeInteger(r.ParcelInfoID) ||
    typeof r.Account !== 'string' ||
    !/^[A-Z0-9]+ *$/.test(r.Account)
  )
    throw Error('Invalid public tax link');
  return '?pcliID=' + r.ParcelInfoID + '&pan=' + accountFor(r, page);
}
async function context(ctx) {
  const { input, writeJson, writeRelationship } = ctx;
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to });
  const requests = {};
  for (const { name, request } of input.captures.captures) {
    const key = 'source_http_request_' + name.replace(/-/g, '_');
    requests[name] = key;
    await writeJson(key, request);
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    );
  }
  async function put(type, key, value, ...sources) {
    await writeJson(key, value);
    for (const src of sources)
      await link(type + '_has_source_http_request', key, requests[src]);
  }

  const request = (name) =>
    input.captures.captures.find((c) => c.name === name).request;
  const req = request('history'),
    id = req.body?.slice(form.length);
  if (
    req.url !== base + 'Search' ||
    req.method !== 'POST' ||
    req.multiValueQueryString ||
    req.body !== form + id ||
    !valid(id)
  )
    throw invalidSourceRecord;
  return { put, link, id, request };
}
import { load } from 'cheerio';

function table($, selector) {
  const result = [];
  $(selector).each((_, row) => {
    const cells = [];
    $(row)
      .children('th,td')
      .each((_, el) => cells.push(text($(el).text())));
    if (cells.length) result.push(cells);
  });
  return result;
}

function money(cell) {
  const v = text(cell).replace(/[,$ ]/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(v)) throw Error('Invalid monetary field');
  return Number(v);
}
function billValues(bill, statement, legal) {
  const rows = table(bill, 'tr'),
    cells = rows.flat();
  const checks = (prefix, value) =>
    cells.filter((x) => x.startsWith(prefix)).length === 2 &&
    cells
      .filter((x) => x.startsWith(prefix))
      .every((x) => upper(x) === upper(prefix + ' ' + value));
  if (
    !checks('Location:', statement.PhysAddress) ||
    !checks('Map/Parcel:', statement.ParcelNumber) ||
    (legal && !cells.includes(legal)) ||
    !cells.includes(statement.tyYEAR + '-' + statement.BillNum) ||
    !cells.includes(statement.tyYEAR + ' Property Tax Statement')
  )
    throw invalidSourceRecord;
  const pos = rows.findIndex((r) => r[0] === 'Building Value'),
    v = rows[pos + 1];
  const total = rows.find((r) => r[0] === 'TOTAL' && r.length === 8);
  const lines = rows.filter((r) => r.length === 7 && r[1].startsWith('$'));
  const fees = lines.filter((r) =>
    ['COLLECTION FEE', 'FIFA FEE', 'GED FEE'].includes(r[0]),
  );
  const levies = lines.filter((r) => !fees.includes(r));
  const legacy =
    !statement.PhysAddress &&
    levies.every(
      (r) =>
        (!r[2] && !r[3] && !r[4]) ||
        (r[0] === 'STATE TAX' && !r[3] && r[2] === r[4] && money(r[6]) === 0),
    );
  if (
    fees.some((r) => r[2] || r[3] || r[4] || r[5] || money(r[6]) < 0) ||
    levies.some(
      (r) =>
        ![
          'COUNTY M&O',
          'SCHOOL M&O',
          'STATE TAX',
          'JASPER CITY HB 463',
        ].includes(r[0]),
    )
  )
    throw invalidSourceRecord;
  const credit = rows.filter((r) => r[0] === 'HTRG Credit');
  if (
    pos < 0 ||
    !total ||
    !levies.length ||
    v.length !== 6 ||
    credit.length > 1 ||
    Math.abs(
      money(total[7]) +
        (credit.length ? money(credit[0][1]) : 0) -
        statement.TotalTax,
    ) > 0.005 ||
    Math.abs(lines.reduce((s, r) => s + money(r[6]), 0) - money(total[7])) >
      0.01
  )
    throw Error('Statement totals conflict ' + statement.tyYEAR);
  if (
    Math.abs(
      levies.reduce((sum, row) => sum + money(row[5] || '0'), 0) -
        money(total[6] || '0'),
    ) > 0.0001 ||
    new Set(levies.map((row) => row[0])).size !== levies.length
  )
    throw invalidSourceRecord;
  const amounts = {
    property_building_amount: money(v[0]),
    property_land_amount: money(v[1]),
    property_market_value_amount: money(v[2]),
    ...(legacy ? {} : { property_assessed_value_amount: money(levies[0][2]) }),
    ...(total[6] ? { millage_rate: money(total[6]) } : {}),
  };
  if (
    amounts.property_building_amount + amounts.property_land_amount !==
    amounts.property_market_value_amount
  )
    throw Error('Inconsistent market value');
  const fields = {
    'COUNTY M&O': 'county_taxable_value_amount',
    'SCHOOL M&O': 'school_taxable_value_amount',
    'JASPER CITY HB 463': 'city_taxable_value_amount',
  };
  for (const r of levies) {
    if (money(r[1]) !== amounts.property_market_value_amount)
      throw Error('Inconsistent levy market value');
    if (legacy) continue;
    // Jasper HB 463 can show a taxable base with no rate and zero tax.
    if (!r[5] && (r[0] !== 'JASPER CITY HB 463' || money(r[6]) !== 0))
      throw Error('Missing levy rate');
    if (
      Math.abs((money(r[4]) * money(r[5] || '0')) / 1000 - money(r[6])) >
        0.01 ||
      money(r[2]) !== amounts.property_assessed_value_amount ||
      money(r[2]) - Math.abs(money(r[3] || '0')) !== money(r[4])
    )
      throw Error('Inconsistent assessment ' + statement.tyYEAR);
    if (fields[r[0]]) amounts[fields[r[0]]] = money(r[4]);
  }
  if (legacy) {
    // Older state-only bases can accompany a zero charge despite
    // positive millage. Use the assessment grid and omit disputed bases.
    // Before detailed levy bases, the template reports all value as
    // land even for improved parcels. Keep only the stated total.
    delete amounts.property_land_amount;
    delete amounts.property_building_amount;
  } else if (new Set(levies.map((r) => money(r[4]))).size === 1) {
    amounts.property_taxable_value_amount = money(levies[0][4]);
    if (levies.every((r) => r[3]))
      amounts.property_exemption_amount = Math.abs(money(levies[0][3]));
  }

  // The printed total in some years includes execution and filing fees.
  // Only the actual tax after relief is a yearly property tax.
  const yearly =
    Math.round(
      (statement.TotalTax - fees.reduce((sum, f) => sum + money(f[6]), 0)) *
        100,
    ) / 100;
  return { amounts, levies, yearly };
}
async function mapPreparedRecord(ctx) {
  const { id, request, put, link } = await context(ctx);
  const { records, current, statement, site, historicalUnit } = search(
    await ctx.readCapture('history'),
    id,
  );
  const query = queryFor(statement, 'TaxBill');
  const docs = documents({ records, statement, current });
  if (ctx.input.captures.captures.length !== docs.length + 1)
    throw invalidSourceRecord;
  async function detail(name, page, record) {
    const req = request(name),
      q = req.multiValueQueryString;
    const html = await ctx.readCapture(name);
    if (
      req.url !== base + page ||
      req.method !== 'GET' ||
      req.body != null ||
      Object.keys(q).length !== 2 ||
      q.pan?.length !== 1 ||
      q.pan[0] !== accountFor(record, page) ||
      q.pcliID?.length !== 1 ||
      q.pcliID[0] !== String(record.ParcelInfoID) ||
      session.test(html) ||
      !html.includes('Pickens County, Georgia')
    )
      throw invalidSourceRecord;
    return load(html);
  }
  const summary = await detail(...docs[0]);
  const fields = table(summary, '#collapseParcelInfo tr').filter(
    ([label]) => label,
  );
  const facts = Object.fromEntries(fields);
  if (Object.keys(facts).length !== fields.length)
    throw Error('Duplicate parcel information');
  const legal = facts['LEGAL DESCRIPTION'];
  const units = [
    ...upper(legal).matchAll(/\bUNIT\s+#?([A-Z0-9]+(?:-[A-Z0-9]+)?)(?=\s|$)/g),
  ];
  if (
    units.length > 1 ||
    (historicalUnit && units[0]?.[1] !== historicalUnit) ||
    (site.unit_identifier &&
      units.length &&
      units[0][1] !== site.unit_identifier)
  )
    throw invalidSourceRecord;
  if (historicalUnit) site.unit_identifier = historicalUnit;
  const info = table(summary, '#collapseTaxInfo tr').filter(
    (r) => r[0] === statement.BillNum,
  );
  if (
    facts.PARCEL !== current.ParcelNumber ||
    facts['ACCOUNT NUMBER'] !== statement.Account ||
    facts['BILL NUMBER'] !== statement.BillNum ||
    legal == null ||
    upper(facts['PROPERTY ADDRESS']) !== upper(current.PhysAddress) ||
    upper(statement.PhysAddress) !== upper(current.PhysAddress) ||
    info.length !== 1 ||
    info[0][1] !== String(statement.tyYEAR) ||
    info[0][2] !== 'REAL' ||
    Math.abs(money(info[0][3]) - statement.TotalTax) > 0.005 ||
    summary('a[href*="TaxBill?"]').attr('href') !== '/Property/TaxBill' + query
  )
    throw invalidSourceRecord;
  const hist = table(summary, '#collapseTaxHistory tr').filter((r) =>
    /^\d{4}$/.test(r[0]),
  );
  // This service displays prior years in the history grid. The newest
  // annual charge comes from the parcel search even on a prior summary.
  if (
    hist.length !== records.length - 1 ||
    hist.some(
      (r) =>
        r.length !== 6 ||
        !records.slice(1).some((x) => String(x.tyYEAR) === r[0]),
    ) ||
    new Set(hist.map((r) => r[0])).size !== hist.length
  )
    throw Error('Incomplete annual history');
  await put(
    'property',
    'property',
    {
      parcel_identifier: current.ParcelNumber,
      property_legal_description_text: legal || null,
      property_type: 'LandParcel',
    },
    'history',
    'summary',
    'taxbill',
  );
  await put(
    'normalized_address',
    'normalized_address',
    site,
    'history',
    'summary',
    'taxbill',
  );
  await link('property_has_address', 'property', 'normalized_address');
  const lot = /\b(?:LT|LOT)\s*(\d+[A-Z]?)\b/i.exec(legal)?.[1] ?? null;
  await put(
    'location',
    'location',
    { lot, township: null, range: null, block: null, section: null },
    'summary',
    'taxbill',
  );
  await link('property_has_location', 'property', 'location');
  await put(
    'tax_authority',
    'tax_authority',
    {
      authority_name: 'Pickens County Tax Commissioner',
      authority_account_identifier: null,
      authority_category: 'County',
    },
    'summary',
    'taxbill',
  );
  await link('property_has_tax_authority', 'property', 'tax_authority');
  for (const [name, page, r] of docs) {
    await put(
      'file',
      'file_' + name.replace('-', '_'),
      {
        original_url: base + page + queryFor(r, page),
        name: 'Pickens County ' + r.tyYEAR + ' ' + page + ' ' + id,
        file_format: null,
      },
      name,
    );
    await link(
      'property_has_file',
      'property',
      'file_' + name.replace('-', '_'),
    );
  }
  let primary;
  for (const r of records) {
    const row = hist.find((h) => h[0] === String(r.tyYEAR));
    const values = {
      tax_year: r.tyYEAR,
      yearly_tax_amount: r.TotalTax,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (row?.[4] && row[4] !== '$')
      values.property_market_value_amount = money(row[4]);
    if (row?.[5] && row[5] !== '$')
      values.property_assessed_value_amount = money(row[5]);
    const doc = docs.find(
      ([name, page, record]) => page === 'TaxBill' && record === r,
    );
    if (doc) {
      const { amounts, levies, yearly } = billValues(
        await detail(...doc),
        r,
        r === statement ? legal : null,
      );
      const exemptions = levies.filter(
        (line) => line[3] && money(line[3]) !== 0,
      );
      for (const [i, line] of exemptions.entries()) {
        const key = 'tax_exemption_' + r.tyYEAR + '_' + i;
        await put(
          'tax_exemption',
          key,
          {
            tax_year: r.tyYEAR,
            exemption_type: null,
            exemption_value: Math.abs(money(line[3])),
            taxable_value_amount: money(line[4]),
            ...(line[5] ? { tax_rate: money(line[5]) / 10 } : {}),
          },
          doc[0],
        );
        if (!primary && (line[0] === 'COUNTY M&O' || exemptions.length === 1))
          primary = {
            from: r === current ? 'tax' : 'tax_' + r.tyYEAR,
            to: key,
          };
      }

      values.yearly_tax_amount = yearly;
      if (
        values.property_market_value_amount != null &&
        values.property_market_value_amount !==
          amounts.property_market_value_amount
      )
        throw Error('Appraisal conflict');
      // A grid assessment may differ from the assessed basis printed on
      // every levy. Omit the disputed amount but retain explicit tax bases.
      if (
        values.property_assessed_value_amount != null &&
        amounts.property_assessed_value_amount != null &&
        values.property_assessed_value_amount !==
          amounts.property_assessed_value_amount
      ) {
        delete amounts.property_assessed_value_amount;
        delete values.property_assessed_value_amount;
      }
      Object.assign(values, amounts);
    }
    const key = r === current ? 'tax' : 'tax_' + r.tyYEAR;
    await put(
      'tax',
      key,
      values,
      'history',
      ...(row || r === statement ? ['summary'] : []),
      ...(doc ? [doc[0]] : []),
    );
    await link('property_has_tax', 'property', key);
    if (row || r === statement) await link('tax_has_file', key, 'file_summary');
    if (doc)
      await link('tax_has_file', key, 'file_' + doc[0].replace('-', '_'));
  }
  await link('tax_has_authority', 'tax', 'tax_authority');
  // The schema permits only one direct exemption edge. Preserve each
  // jurisdiction's distinct amount, base, rate and provenance.
  if (primary) await link('tax_has_exemptions', primary.from, primary.to);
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
