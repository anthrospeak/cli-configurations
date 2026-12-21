import { load } from 'cheerio';

const base = 'https://walkerproperty.assurancegov.com/Property/';
const form =
  'PropertySearchYear=0&PropertySearchType=parcel&SearchCriteria.Criteria1=';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)\d{4}[a-zA-Z0-9]? {0,5}\d{3}(?:[a-zA-Z0-9]{1,5})?$/.test(id);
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
    /\b(UNIT|BLDG|STE|APT|SUITE|UNKNOWN|UNK|UNASSIGNED|TBD|TBA|MISSING|UNNAMED|NA|NOT ASSIGNED|NO NAME|ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX|P O BOX|REDACTED|UNDEFINED|NO STREET|NO NAME|NONAME|NOT PROVIDED|NOT APPLICABLE|NOT KNOWN|NOT SET|TEST|VARIOUS|PENDING|NOT AVAILABLE|NO SITE|UNADDRESSED|UNLOCATED|PARCEL|N A|X+)\b/.test(
      name,
    ) ||
    (unit &&
      /^(?:0+|NONE|NA|UNKNOWN|TBD|TBA|NULL|UNK|UNASSIGNED|REDACTED|MISSING|PENDING|UNIT|APT|STE|SUITE|X+)$/.test(
        unit,
      ))
  )
    throw new InvalidEvidence('INVALID_SITE_ADDRESS');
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
    county_name: 'Walker',
  };
}
// Quote bare ID tokens before parsing. Skip whole strings so embedded text
// cannot masquerade as a key, and leave the original capture untouched.
function preserveIds(raw) {
  return raw.replace(
    /("(?:ParcelID|ParcelInfoID)"\s*:\s*)([1-9]\d*)(?=\s*[,}])|"(?:[^"\\]|\\.)*"/g,
    (token, key, digits) => (key ? key + '"' + digits + '"' : token),
  );
}
const positiveId = (id) => typeof id === 'string' && /^0*[1-9]\d*$/.test(id);

function search(html, id) {
  const m = /"data":\{"Data":(\[.*?\]),"Total":(\d+)/.exec(html);
  if (!valid(id) || !m || session.test(html))
    throw new InvalidEvidence('INVALID_TAX_SEARCH');
  const all = parseEvidence(preserveIds(m[1]));
  if (
    !Array.isArray(all) ||
    !all.length ||
    all.length !== Number(m[2]) ||
    all.some(
      (r) =>
        !r ||
        compact(r.ParcelNumber) !== compact(id) ||
        (id.includes(' ') && id !== r.ParcelNumber) ||
        r.ParcelNumberFormatted !== r.ParcelNumber,
    )
  )
    throw new InvalidEvidence('AMBIGUOUS_TAX_SEARCH');
  // A mobile home can be taxed under its own distinct account at the land PIN.
  const records = all
    .filter((r) => r.PropertyType === 'Real')
    .sort((a, b) => b.tyYEAR - a.tyYEAR);
  for (const record of records) {
    if (typeof record.Account === 'string')
      record.Account = record.Account.trim();
  }
  const current = records[0],
    statement = records.find((r) => r.BalanceDue === 0);
  if (
    !current ||
    !statement ||
    !positiveId(current.ParcelID) ||
    !positiveId(statement.ParcelInfoID) ||
    typeof statement.Account !== 'string' ||
    !/^(?:[A-Z0-9]+|\d{4}-\d+-PCL)$/.test(statement.Account) ||
    new Set(records.map((r) => r.tyYEAR)).size !== records.length ||
    new Set(records.map((r) => r.ParcelInfoID)).size !== records.length
  )
    throw new InvalidEvidence('INVALID_SETTLED_HISTORY');
  const site = address(current.PhysAddress);
  const street = line(current.PhysAddress);
  for (const r of records) {
    const prior = line(r.PhysAddress);
    if (
      r.TaxType !== 'REAL' ||
      r.ParcelID !== current.ParcelID ||
      r.ParcelNumber !== current.ParcelNumber ||
      !valid(r.ParcelNumber) ||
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
      !positiveId(r.ParcelInfoID) ||
      (prior && prior !== street && prior !== street.replace(/^\d+[A-Z]? /, ''))
    )
      throw new InvalidEvidence('CONFLICTING_TAX_RECORD');
  }
  return { current, records, statement, site };
}
// The same ParcelID and PIN carry through legacy bills with blank locations.
// Their charge breakdowns distinguish taxes from fees included in TotalTax.
function documents({ records, current, statement }) {
  if (line(statement.PhysAddress) !== line(current.PhysAddress))
    throw new InvalidEvidence('INCONSISTENT_SETTLED_SITE');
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
    !positiveId(r.ParcelInfoID) ||
    typeof r.Account !== 'string' ||
    !/^(?:[A-Z0-9]+|\d{4}-\d+-PCL)$/.test(r.Account)
  )
    throw new InvalidEvidence('INVALID_TAX_LINK');
  return '?pcliID=' + r.ParcelInfoID + '&pan=' + accountFor(r, page);
}
function context(ctx) {
  // A late historical bill can invalidate the entire parcel. Stage all
  // entities and links until the final levy and summary have reconciled.
  const { input } = ctx;
  const writes = [];
  const stageEntity = (name, value) =>
    writes.push(() => ctx.writeJson(name, value));
  const link = (type, from, to) =>
    writes.push(() =>
      ctx.writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to }),
    );
  const requests = Object.create(null);
  for (const { name, request } of input.captures.captures) {
    const key = 'source_http_request_' + name.replace(/-/g, '_');
    requests[name] = key;
    stageEntity(key, request);
    link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    );
  }
  function put(type, key, value, ...sources) {
    stageEntity(key, value);
    for (const src of sources)
      link(type + '_has_source_http_request', key, requests[src]);
  }

  const request = (name) => {
    const req = input.captures.captures.find((c) => c.name === name)?.request;
    if (!req) throw new InvalidEvidence('MISSING_TAX_REQUEST');
    return req;
  };
  const req = request('history'),
    id = typeof req.body === 'string' ? req.body.slice(form.length) : null;
  if (
    req.url !== base + 'Search' ||
    req.method !== 'POST' ||
    req.json != null ||
    req.multiValueQueryString ||
    req.headers?.['content-type'] !== 'application/x-www-form-urlencoded' ||
    Object.keys(req.headers).length !== 1 ||
    req.body !== form + id ||
    !valid(id)
  )
    throw new InvalidEvidence('INVALID_PARCEL_SEARCH');
  const key = input.captures.request_identifier;
  if (key != null && (!valid(key) || compact(key) !== id))
    throw new InvalidEvidence('REQUEST_IDENTIFIER_MISMATCH');
  return { put, link, id, request, writes };
}

function table($, selector) {
  const result = [];
  $(selector).each((_, row) => {
    const cells = [];
    cells.nodes = $(row).children('th,td').toArray();
    for (const el of cells.nodes) cells.push(text($(el).text()));
    if (cells.length) result.push(cells);
  });
  return result;
}

// Use the exact cell selected by the parser, including for repeated amounts.
function cellSelector(node) {
  const steps = [];
  for (let el = node; el?.name; el = el.parent) {
    const siblings = el.parent.children.filter((s) => s.name === el.name);
    steps.unshift(el.name + ':nth-of-type(' + (siblings.indexOf(el) + 1) + ')');
  }
  return steps.join(' > ');
}

function money(cell) {
  const v = text(cell).replace(/[,$ ]/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(v) || !Number.isFinite(Number(v)))
    throw new InvalidEvidence('INVALID_MONETARY_FIELD');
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
    cells.filter((v) => /^\d{4} Property Tax Statement$/.test(v)).length !==
      1 ||
    !cells.includes(statement.tyYEAR + '-' + statement.BillNum) ||
    !cells.includes(statement.tyYEAR + ' Property Tax Statement')
  )
    throw new InvalidEvidence('STATEMENT_IDENTITY_CONFLICT');
  const pos = rows.findIndex((r) => r[0] === 'Building Value'),
    v = rows[pos + 1];
  const totals = rows.filter((r) => r[0] === 'TOTAL' && r.length === 8);
  if (
    totals.length !== 1 ||
    rows.filter((r) => r[0] === 'Building Value').length !== 1
  )
    throw new InvalidEvidence('AMBIGUOUS_BILL_TOTALS');
  const total = totals[0];
  const lines = rows.filter((r) => r.length === 7 && r[1].startsWith('$'));
  // Flat charges share the statement total but are not ad valorem taxes.
  const fees = lines.filter((r) =>
    [
      'PUBLIC SAFETY FEE',
      'FIRE SERVICES',
      'FIRE SERVICES2',
      'PUBLIC HEALTH FACILITY & SERV',
      'FIFA',
      'COLLECTION COST',
    ].includes(r[0]),
  );
  const levies = lines.filter((r) => !fees.includes(r));
  const known = new Set(['COUNTY M&O', 'SCHOOL M&O', 'STATE TAX']);
  if (
    fees.some(
      (r) => r[5] || money(r[6]) < 0 || money(r[1]) !== money(v?.[2]),
    ) ||
    levies.some((r) => !known.has(r[0]))
  )
    throw new InvalidEvidence('UNSUPPORTED_TAX_CHARGE');
  const other = rows.filter((r) => r[0] === 'Other Fees');
  if (other.length !== 1 || other[0].length !== 2)
    throw new InvalidEvidence('MISSING_FEE_SUMMARY');
  const credit = rows.filter((r) => r[0] === 'HTRG Credit');
  const currentTax = rows.filter((r) => r[0] === 'Current Taxes Due');
  if (currentTax.length !== 1 || money(currentTax[0][1]) !== money(total[7]))
    throw new InvalidEvidence('CONFLICTING_CURRENT_TAX');
  if (
    pos < 0 ||
    !total ||
    !['COUNTY M&O', 'SCHOOL M&O'].every((k) =>
      levies.some((r) => r[0] === k),
    ) ||
    v?.length !== 6 ||
    credit.length > 1 ||
    (credit.length && money(credit[0][1]) > 0) ||
    Math.abs(
      money(total[7]) +
        money(other[0][1]) +
        (credit.length ? money(credit[0][1]) : 0) -
        statement.TotalTax,
    ) > 0.005 ||
    Math.abs(lines.reduce((s, r) => s + money(r[6]), 0) - money(total[7])) >
      0.01
  )
    throw new InvalidEvidence('STATEMENT_TOTAL_CONFLICT');
  if (
    Math.abs(
      levies.reduce((sum, row) => sum + money(row[5] || '0'), 0) -
        money(total[6] || '0'),
    ) > 0.0001 ||
    new Set(levies.map((row) => row[0])).size !== levies.length
  )
    throw new InvalidEvidence('CONFLICTING_LEVIES');
  const amounts = {
    property_building_amount: money(v[0]),
    property_land_amount: money(v[1]),
    property_market_value_amount: money(v[2]),
    ...(levies[0][2]
      ? { property_assessed_value_amount: money(levies[0][2]) }
      : {}),
    ...(total[6] ? { millage_rate: money(total[6]) } : {}),
  };
  if (
    amounts.property_building_amount < 0 ||
    amounts.property_land_amount < 0 ||
    (amounts.property_assessed_value_amount != null &&
      amounts.property_assessed_value_amount < 0) ||
    amounts.property_building_amount + amounts.property_land_amount !==
      amounts.property_market_value_amount
  )
    throw new InvalidEvidence('INVALID_MARKET_VALUE');
  const fields = {
    'COUNTY M&O': 'county_taxable_value_amount',
    'SCHOOL M&O': 'school_taxable_value_amount',
  };
  // Some older bills repeat the gross assessment as the taxable base
  // even where net tax reflects relief. Keep the posted net tax, never
  // reverse-engineer a reduced basis from the payment or the rate.
  let common = true;
  for (const r of levies) {
    // Legacy statements can omit every basis. Retain the history assessment.
    if (
      !r[2] &&
      !r[3] &&
      !r[4] &&
      !levies[0][2] &&
      money(r[1]) === amounts.property_market_value_amount &&
      money(r[5]) >= 0 &&
      money(r[6]) >= 0
    ) {
      common = false;
      continue;
    }
    if (
      money(r[1]) !== amounts.property_market_value_amount ||
      money(r[2]) !== amounts.property_assessed_value_amount ||
      money(r[2]) - Math.abs(money(r[3] || '0')) !== money(r[4]) ||
      money(r[4]) < 0 ||
      money(r[5] || '0') < 0 ||
      money(r[6]) < 0
    )
      throw new InvalidEvidence('INVALID_ASSESSMENT');
    if (
      Math.abs((money(r[4]) * money(r[5] || '0')) / 1000 - money(r[6])) > 0.01
    ) {
      common = false;
      continue;
    }
    if (fields[r[0]]) amounts[fields[r[0]]] = money(r[4]);
  }
  if (common && new Set(levies.map((r) => money(r[4]))).size === 1) {
    amounts.property_taxable_value_amount = money(levies[0][4]);
    if (levies.every((r) => r[3]))
      amounts.property_exemption_amount = Math.abs(money(levies[0][3]));
  }
  // Subtract flat service fees, preserving any HTRG relief.
  const yearly =
    Math.round(
      (money(total[7]) +
        (credit.length ? money(credit[0][1]) : 0) -
        fees.reduce((sum, f) => sum + money(f[6]), 0)) *
        100,
    ) / 100;
  if (yearly < 0) throw new InvalidEvidence('NEGATIVE_NET_TAX');
  return { amounts, levies, yearly, valuation: v, total, fees, credit };
}
class InvalidEvidence extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function parseEvidence(raw) {
  try {
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new InvalidEvidence('INVALID_CAPTURE_JSON');
    throw error;
  }
}

export async function handler(ctx) {
  const { captures, capture_documents: docs } = ctx.input;
  if (captures?.sourceUrl !== base + 'Search')
    return ctx.reject('INVALID_REGISTER_SOURCE');
  if (!Array.isArray(captures?.captures) || !captures.captures.length)
    return ctx.reject('MISSING_CAPTURES');
  const names = captures.captures.map((c) => c?.name);
  if (
    names.some((n) => typeof n !== 'string' || !n) ||
    new Set(names).size !== names.length
  )
    return ctx.reject('INVALID_CAPTURE_NAMES');
  if (!docs || names.some((name) => !Object.hasOwn(docs, name) || !docs[name]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  try {
    return await transform(ctx);
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject(error.code);
    throw error;
  }
}

async function transform(ctx) {
  const { id, request, put, link, writes } = context(ctx);
  const { records, current, statement, site } = search(
    await ctx.readCapture('history'),
    id,
  );
  const requested = ctx.input.captures.request_identifier;
  if (requested?.includes(' ') && requested !== current.ParcelNumber)
    return ctx.reject('REQUEST_IDENTIFIER_MISMATCH');
  const query = queryFor(statement, 'TaxBill');
  const docs = documents({ records, statement, current });
  if (ctx.input.captures.captures.length !== docs.length + 1)
    throw new InvalidEvidence('TAX_CAPTURE_MISMATCH');
  async function detail(name, page, record) {
    const req = request(name),
      q = req.multiValueQueryString;
    const html = await ctx.readCapture(name);
    if (
      req.url !== base + page ||
      req.method !== 'GET' ||
      req.body != null ||
      req.json != null ||
      Object.keys(req.headers ?? {}).length ||
      !q ||
      !Array.isArray(q.pan) ||
      !Array.isArray(q.pcliID) ||
      Object.keys(q).length !== 2 ||
      q.pan?.length !== 1 ||
      q.pan[0] !== accountFor(record, page) ||
      q.pcliID?.length !== 1 ||
      q.pcliID[0] !== record.ParcelInfoID ||
      session.test(html) ||
      !html.includes('Walker County, Georgia')
    )
      throw new InvalidEvidence('INVALID_TAX_DETAIL');
    return load(html);
  }
  for (const [, page, record] of docs) queryFor(record, page);
  const summary = await detail(...docs[0]);
  const fields = table(summary, '#collapseParcelInfo tr').filter(
    ([label]) => label,
  );
  const facts = Object.fromEntries(fields);
  if (Object.keys(facts).length !== fields.length)
    throw new InvalidEvidence('DUPLICATE_PARCEL_INFO');
  const legal = facts['LEGAL DESCRIPTION'];
  if (typeof legal !== 'string' || !legal)
    throw new InvalidEvidence('MISSING_LEGAL_DESCRIPTION');
  const units = [
    ...upper(legal).matchAll(/\bUNIT\s+#?([A-Z0-9]+(?:-[A-Z0-9]+)?)(?=\s|$)/g),
  ];
  if (
    units.length > 1 ||
    (units.length && units[0][1] !== site.unit_identifier)
  )
    throw new InvalidEvidence('CONFLICTING_SITE_UNITS');
  const info = table(summary, '#collapseTaxInfo tr').filter(
    (r) => r[0] === statement.BillNum,
  );
  if (
    facts.PARCEL !== text(current.ParcelNumber) ||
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
    throw new InvalidEvidence('SUMMARY_CONFLICT');
  const hist = table(summary, '#collapseTaxHistory tr').filter((r) =>
    /^\d{4}$/.test(r[0]),
  );
  // Walker's grid omits the newest year even on a prior settled
  // summary. Require every older year and verify the newest bill when
  // settled. An open bill without a history valuation has no tax facts
  // beyond a gross total that can include service fees.
  if (
    records.some(
      (r) => r !== current && !hist.some((h) => h[0] === String(r.tyYEAR)),
    ) ||
    hist.some(
      (r) => r.length !== 6 || !records.some((x) => String(x.tyYEAR) === r[0]),
    ) ||
    new Set(hist.map((r) => r[0])).size !== hist.length
  )
    throw new InvalidEvidence('INCOMPLETE_TAX_HISTORY');
  for (const row of hist) {
    const r = records.find((r) => String(r.tyYEAR) === row[0]);
    // The history grid sometimes includes payment adjustments. Accept the
    // amount paid only as a cross-check, never as a tax assessment.
    if (
      Math.abs(money(row[2]) - r.TotalTax) > 0.005 &&
      !(
        r.BalanceDue === 0 &&
        Number.isFinite(r.AmountPaid) &&
        Math.abs(money(row[2]) - r.AmountPaid) <= 0.005
      )
    )
      throw new InvalidEvidence('ANNUAL_HISTORY_CONFLICT');
  }
  const supported = records.filter(
    (r) =>
      r.BalanceDue === 0 ||
      hist.some(
        (row) =>
          row[0] === String(r.tyYEAR) &&
          [row[4], row[5]].some((v) => v && v !== '$'),
      ),
  );
  const mappings = [];
  function trace(name, row, index, entity, field) {
    const selector = cellSelector(row.nodes[index]);
    mappings.push({ name, selector, entity, field, expected: row[index] });
  }
  const fact = (label) => fields.find(([name]) => name === label);
  trace('summary', fact('PARCEL'), 1, 'property', 'parcel_identifier');
  if (legal)
    trace(
      'summary',
      fact('LEGAL DESCRIPTION'),
      1,
      'property',
      'property_legal_description_text',
    );
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
  ])
    if (site[field])
      trace(
        'summary',
        fact('PROPERTY ADDRESS'),
        1,
        'normalized_address',
        field,
      );
  put(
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
  put(
    'normalized_address',
    'normalized_address',
    site,
    'history',
    'summary',
    'taxbill',
  );
  link('property_has_address', 'property', 'normalized_address');
  // Multiple lots stay together in the legal description.
  const lots = [
    ...legal.matchAll(/\b(?:LT|LOT)\s*(?:NO\.?\s+)?(\d+[A-Z]?)\b/gi),
  ];
  const lot =
    lots.length === 1 && !/(?:&|,|\bAND\b|\bLAND LOT\b)/i.test(legal)
      ? lots[0][1]
      : null;
  put(
    'location',
    'location',
    { lot, township: null, range: null, block: null, section: null },
    'summary',
    'taxbill',
  );
  link('property_has_location', 'property', 'location');
  put(
    'parcel',
    'parcel',
    { parcel_identifier: current.ParcelNumber },
    'history',
    'summary',
  );
  link('property_has_parcel', 'property', 'parcel');
  trace('summary', fact('PARCEL'), 1, 'parcel', 'parcel_identifier');
  if (lot) trace('summary', fact('LEGAL DESCRIPTION'), 1, 'location', 'lot');
  const bills = new Map();
  for (const [name, page, r] of docs) {
    if (page === 'TaxBill') {
      const bill = await detail(name, page, r);
      if (
        name.startsWith('bill-') &&
        bill('body')
          .text()
          .includes('Tax Bill does not exist for this parcel.') &&
        !bill('body').text().includes('Map/Parcel:')
      )
        continue;
      bills.set(name, bill);
    }
    put(
      'file',
      'file_' + name.replace('-', '_'),
      {
        original_url: base + page + queryFor(r, page),
        name: 'Walker County ' + r.tyYEAR + ' ' + page + ' ' + id,
        file_format: null,
      },
      name,
    );
    link('property_has_file', 'property', 'file_' + name.replace('-', '_'));
  }

  for (const r of supported) {
    const jurisdictions = [];
    const key = r === supported[0] ? 'tax' : 'tax_' + r.tyYEAR;
    const row = hist.find((h) => h[0] === String(r.tyYEAR));
    if (row) trace('summary', row, 0, key, 'tax_year');
    if (r === statement) trace('summary', info[0], 1, key, 'tax_year');
    const values = {
      tax_year: r.tyYEAR,
      // A register total alone can include service fees.
      yearly_tax_amount: null,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (row?.[4] && row[4] !== '$') {
      trace('summary', row, 4, key, 'property_market_value_amount');
      values.property_market_value_amount = money(row[4]);
    }
    if (row?.[5] && row[5] !== '$')
      values.property_assessed_value_amount = money(row[5]);
    const doc = docs.find(
      ([name, page, record]) =>
        page === 'TaxBill' && record === r && bills.has(name),
    );
    if (doc) {
      const { amounts, levies, yearly, valuation, total, fees, credit } =
        billValues(bills.get(doc[0]), r, r === statement ? legal : null);
      for (const [index, line] of levies.entries()) {
        const jurisdiction = 'tax_jurisdiction_' + r.tyYEAR + '_' + index;
        const jurisdiction_type = {
          'COUNTY M&O': 'County',
          'STATE TAX': 'State',
          'SCHOOL M&O': 'School District',
        }[line[0]];
        put(
          'tax_jurisdiction',
          jurisdiction,
          { jurisdiction_name: line[0], jurisdiction_type },
          doc[0],
        );
        jurisdictions.push(jurisdiction);
        trace(doc[0], line, 0, jurisdiction, 'jurisdiction_name');
        if (!line[3] || !money(line[3])) continue;
        const exemption = 'tax_exemption_' + r.tyYEAR + '_' + index;
        put(
          'tax_exemption',
          exemption,
          {
            tax_year: r.tyYEAR,
            exemption_type: null,
            exemption_value: Math.abs(money(line[3])),
            taxable_value_amount: money(line[4]),
            ...(line[5]
              ? { tax_rate: Number((money(line[5]) / 10).toFixed(6)) }
              : {}),
          },
          doc[0],
        );
        trace(doc[0], line, 3, exemption, 'exemption_value');
        trace(doc[0], line, 4, exemption, 'taxable_value_amount');
        if (line[5]) trace(doc[0], line, 5, exemption, 'tax_rate');
        link('tax_jurisdiction_has_tax_exemption', jurisdiction, exemption);
      }
      if (r === current && valuation[3] && money(valuation[3]) > 0) {
        const acres = money(valuation[3]);
        put(
          'lot',
          'lot',
          {
            lot_size_acre: acres,
            lot_type:
              acres > 0.25
                ? 'GreaterThanOneQuarterAcre'
                : 'LessThanOrEqualToOneQuarterAcre',
            lot_area_sqft: null,
            lot_length_feet: null,
            lot_width_feet: null,
            landscaping_features: null,
            view: null,
            fencing_type: null,
            fence_height: null,
            fence_length: null,
            lot_condition_issues: null,
            driveway_material: null,
            driveway_condition: null,
          },
          doc[0],
        );
        link('property_has_lot', 'property', 'lot');
        for (const field of ['lot_size_acre', 'lot_type'])
          trace(doc[0], valuation, 3, 'lot', field);
      }
      values.yearly_tax_amount = yearly;
      if (
        values.property_market_value_amount != null &&
        values.property_market_value_amount !==
          amounts.property_market_value_amount
      )
        throw new InvalidEvidence('APPRAISAL_CONFLICT');
      if (
        values.property_assessed_value_amount != null &&
        amounts.property_assessed_value_amount != null &&
        values.property_assessed_value_amount !==
          amounts.property_assessed_value_amount
      )
        throw new InvalidEvidence('ASSESSMENT_CONFLICT');
      Object.assign(values, amounts);
      for (const line of levies) {
        const field =
          line[0] === 'COUNTY M&O'
            ? 'county_taxable_value_amount'
            : line[0] === 'SCHOOL M&O'
              ? 'school_taxable_value_amount'
              : null;
        if (field && amounts[field] != null) trace(doc[0], line, 4, key, field);
        if (amounts.property_taxable_value_amount != null)
          trace(doc[0], line, 4, key, 'property_taxable_value_amount');
        if (amounts.property_exemption_amount != null)
          trace(doc[0], line, 3, key, 'property_exemption_amount');
      }
      trace(doc[0], valuation, 0, key, 'property_building_amount');
      trace(doc[0], valuation, 1, key, 'property_land_amount');
      trace(doc[0], valuation, 2, key, 'property_market_value_amount');
      if (amounts.property_assessed_value_amount != null)
        trace(doc[0], levies[0], 2, key, 'property_assessed_value_amount');
      if (total[6]) trace(doc[0], total, 6, key, 'millage_rate');
      trace(doc[0], total, 7, key, 'yearly_tax_amount');
      for (const fee of fees) trace(doc[0], fee, 6, key, 'yearly_tax_amount');
      for (const relief of credit)
        trace(doc[0], relief, 1, key, 'yearly_tax_amount');
    }
    if (
      values.property_assessed_value_amount != null &&
      row?.[5] &&
      row[5] !== '$'
    )
      trace('summary', row, 5, key, 'property_assessed_value_amount');
    put(
      'tax',
      key,
      values,
      'history',
      ...(row || r === statement ? ['summary'] : []),
      ...(doc ? [doc[0]] : []),
    );
    link('property_has_tax', 'property', key);
    for (const j of jurisdictions) link('tax_has_tax_jurisdiction', key, j);
  }
  for (const { name, selector, entity, field, expected } of mappings) {
    if (text(ctx.map(name, selector, { entity, field })) !== expected)
      return ctx.block('TAX_CELL_SELECTOR_MISMATCH');
  }
  for (const write of writes) await write();
}
