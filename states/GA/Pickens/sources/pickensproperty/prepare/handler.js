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
    throw Error('Missing or ambiguous Pickens tax address');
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
    throw Error('Missing public Pickens search');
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
    throw Error('Ambiguous tax search');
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
      throw Error('Conflicting tax record ' + r.tyYEAR);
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
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    !valid(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Provide only compact Pickens parcel_id');
  const response = await tools.http.request({
    url: base + 'Search',
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form + id,
  });
  if (response.status !== 200)
    throw Error('Tax search HTTP ' + response.status);
  const data = search(response.text(), id);
  await tools.capture.save('history', response);
  // Payment forms on open bills contain session-specific state.
  for (const [name, page, r] of documents(data)) {
    const detail = await tools.http.get(base + page + queryFor(r, page));
    if (
      detail.status !== 200 ||
      session.test(detail.text()) ||
      !detail.text().includes(r.ParcelNumber) ||
      !detail.text().includes('Pickens County, Georgia')
    )
      throw Error('Unavailable or session-bearing Pickens ' + name);
    await tools.capture.save(name, detail);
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
