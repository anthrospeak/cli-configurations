const base = 'https://gordonproperty.assurancegov.com/Property/';
const form =
  'PropertySearchYear=0&PropertySearchType=parcel&SearchCriteria.Criteria1=';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!0+$)(?=[A-Z0-9]*\d{3})[A-Z0-9]{6,14}$/.test(id);
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => text(v).toUpperCase();
const session =
  /__RequestVerificationToken|sessionid|access_token|__VIEWSTATE|name=["']password/i;
function address(value) {
  const words = upper(value).split(' '),
    number = words.shift();
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const suffixes =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'.split(
      ' ',
    );
  // Preserve a separately printed trailing designator. Never infer it from the APN.
  const unit =
    /^(?:[A-Z]|[1-9][0-9]*[A-Z]?)$/.test(words.at(-1)) &&
    !direction.test(words.at(-1)) &&
    suffixes.some((s) => upper(s) === words.at(-2))
      ? words.pop()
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
    /\b(UNIT|BLDG|STE|APT|SUITE|UNKNOWN|UNK|UNASSIGNED|TBD|TBA|MISSING|UNNAMED|NA|NOT ASSIGNED|NO NAME|ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX|TEST|VARIOUS|PENDING|X+)\b/.test(
      upper(value),
    ) ||
    (unit && !/^(?:[A-Z]|[1-9]\d*[A-Z]?)$/.test(unit))
  )
    throw Error('Missing or ambiguous Gordon tax address');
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
    county_name: 'Gordon',
  };
}
function search(html, id) {
  const m = /"data":\{"Data":(\[.*?\]),"Total":(\d+)/.exec(html);
  if (!valid(id) || !m || session.test(html))
    throw Error('Missing public Gordon search');
  const all = JSON.parse(m[1]);
  if (
    !all.length ||
    all.length !== Number(m[2]) ||
    all.some((r) => r.ParcelNumber !== id || r.ParcelNumberFormatted !== id)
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
    !Number.isSafeInteger(statement.ParcelInfoID) ||
    !/^[A-Z0-9]+$/.test(statement.Account) ||
    new Set(records.map((r) => r.tyYEAR)).size !== records.length
  )
    throw Error('Missing settled real property summary or duplicate year');
  const site = address(current.PhysAddress);
  for (const r of records) {
    if (
      r.TaxType !== 'REAL' ||
      r.ParcelID !== current.ParcelID ||
      !Number.isInteger(r.tyYEAR) ||
      r.tyYEAR < 1900 ||
      r.tyYEAR > 2026 ||
      r.tyYEAR !== r.tyYEAR_BILLING ||
      !Number.isFinite(r.TotalTax) ||
      r.TotalTax < 0 ||
      !r.BillNum ||
      (upper(r.PhysAddress) !== upper(current.PhysAddress) &&
        !(
          r !== current &&
          (!text(r.PhysAddress) ||
            (site.unit_identifier &&
              upper(r.PhysAddress) ===
                upper(current.PhysAddress)
                  .slice(0, -site.unit_identifier.length)
                  .trim()))
        ))
    )
      throw Error('Conflicting tax record ' + r.tyYEAR);
  }
  return { current, records, statement, site };
}
// Retain the full annual grid. Follow bill links only for settled real
// property with a matching complete street and designator.
function documents({ records, current, statement }) {
  const bills = records.filter(
    (r) =>
      r.BalanceDue === 0 && upper(r.PhysAddress) === upper(current.PhysAddress),
  );
  if (bills[0] !== statement) throw Error('Inconsistent settled site');
  return [
    ['summary', 'Summary', statement],
    ...bills.map((r) => [
      r === statement ? 'taxbill' : 'bill-' + r.tyYEAR,
      'TaxBill',
      r,
    ]),
  ];
}
function queryFor(r) {
  if (!Number.isSafeInteger(r.ParcelInfoID) || !/^[A-Z0-9]+$/.test(r.Account))
    throw Error('Invalid public tax link');
  return '?pcliID=' + r.ParcelInfoID + '&pan=' + r.Account;
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    !valid(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Provide only compact Gordon parcel_id');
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
    const detail = await tools.http.get(base + page + queryFor(r));
    if (
      detail.status !== 200 ||
      session.test(detail.text()) ||
      !detail.text().includes(id)
    )
      throw Error('Unavailable or session-bearing Gordon ' + name);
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
