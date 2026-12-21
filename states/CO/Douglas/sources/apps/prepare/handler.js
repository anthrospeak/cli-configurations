function clean(v) {
  return String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}
function present(v) {
  return (
    typeof v === 'string' &&
    !!clean(v) &&
    !/\b(?:UNASSIGNED|UNAVAILABLE|UNKNOWN|UNK|NO NAME|NOT APPLICABLE|UNDEFINED|UNDEVELOPED|NOT PROVIDED|TBD|UNDETERMINED|NONE|NULL|N\/?A|PENDING|VACANT|NOT ASSIGNED|NO ADDRESS|NOT AVAILABLE|NO SITUS|UNNAMED|PO BOX|PLACEHOLDER|REDACTED|WITHHELD)\b/.test(
      clean(v),
    )
  );
}
function normalized({ number, pre, name, suffix, post, unit, city, zip }) {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !present(name) ||
    /\b(?:APT|UNIT|SUITE|STE|BLDG|P O BOX)\b/.test(name) ||
    !/[A-Z]/.test(name) ||
    !present(city) ||
    !/^[A-Z '-]+$/.test(city) ||
    typeof zip !== 'string' ||
    !/^8[01]\d{3}(?:\d{4})?$/.test(zip) ||
    (unit && (!present(unit) || !/^(?!0+$)[A-Z0-9-]+$/.test(unit)))
  )
    throw Error('Missing or invalid Colorado address');
  return {
    county_name: 'Douglas',
    country_code: 'US',
    state_code: 'CO',
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.length === 9 && !zip.endsWith('0000') ? zip.slice(5) : null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
  };
}
const endpoint = 'https://apps.douglas.co.us/assessor/account-query';
const base = 'https://apps.douglas.co.us/realware/DATA/';
const validId = (id) => typeof id === 'string' && /^(?!0{12})\d{12}$/.test(id);
function account(data, id) {
  const hit = data.hits?.hits?.[0],
    a = hit?._source;
  if (
    !validId(id) ||
    data.error ||
    data.timed_out !== false ||
    data._shards?.failed !== 0 ||
    data.hits?.total !== 1 ||
    data.hits?.hits?.length !== 1 ||
    a?.state_parcel_number !== id ||
    !/^R\d+$/.test(a.account_number) ||
    a.account_number !== hit._id ||
    a.account_status !== 'Active' ||
    a.land_survey?.county !== 'Douglas' ||
    a.land_survey.state !== 'Colorado'
  )
    throw Error('Missing or conflicting Douglas assessor account');
  return a;
}
function detailURL(a) {
  const years = a.value_history.map((x) => x.tax_year);
  if (
    !years.length ||
    years.some((y) => !Number.isInteger(y) || y < 1900 || y > 2100) ||
    new Set(years).size !== years.length
  )
    throw Error('Invalid assessor years');
  return base + Math.max(...years) + '/detail/' + a.account_number + '.json';
}
function checkCard(c, a) {
  const s = c.addresses?.[0],
    p = a.primary_address;
  if (
    c.isPrivate !== false ||
    c.stateParcelNumber !== a.state_parcel_number ||
    c.accountNumber !== a.account_number ||
    c.accountType !== a.account_type ||
    c.taxDistrictNumber !== a.tax_district_number ||
    clean(c.legalDescription) !== clean(a.legal_description) ||
    c.addresses?.length !== 1 ||
    s?.isPrimary !== true ||
    !p ||
    clean(s.city) !== clean(p.city) ||
    clean(s.street) !== clean(p.street_address) ||
    typeof s.zipCode !== 'string' ||
    s.zipCode.slice(0, 5) !== p.zip_code ||
    (s.state && !['CO', 'COLORADO'].includes(clean(s.state))) ||
    s.street2 ||
    (s.unit && clean(s.unit) !== clean(p.unit_number)) ||
    (s.unitNumber && clean(s.unitNumber) !== clean(p.unit_number)) ||
    (c.subdivision?.name && clean(c.subdivision.name) !== clean(a.subdivision?.name))
  )
    throw Error('Conflicting or private assessor detail');
  const parts = {
    number: clean(p.address_number),
    pre: clean(p.pre_direction_code),
    name: clean(p.street_name),
    suffix: clean(p.street_type),
    post: clean(p.post_direction_code),
    unit: clean(p.unit_number),
    city: clean(p.city),
    zip: s.zipCode,
  };
  const line = [parts.number, parts.pre, parts.name, parts.suffix, parts.post]
    .filter(Boolean)
    .join(' ');
  const full = clean(s.street);
  if (
    parts.unit
      ? !(
          full.startsWith(line + ' ') &&
          full.slice(line.length + 1).replace(/^(?:(?:UNIT|APT|SUITE|STE) |# ?)/, '') === parts.unit
        )
      : line !== full
  )
    throw Error('Conflicting street or unit');
  return normalized(parts);
}
async function acquireParcel({ input, params = {}, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    !validId(input.parcel_id) ||
    Object.keys(params).length
  )
    throw Error('Expected only a twelve-digit string parcel_id');
  const id = input.parcel_id;
  const result = await tools.http.request({
    method: 'POST',
    url: endpoint,
    headers: { 'content-type': 'application/json' },
    json: { query: { term: { state_parcel_number: id } }, size: 2 },
  });
  if (result.status !== 200) throw Error('Assessor search HTTP ' + result.status);
  const a = account(result.json(), id);
  const page = await tools.http.request({ method: 'GET', url: detailURL(a) });
  if (page.status !== 200) throw Error('Assessor detail HTTP ' + page.status);
  const c = page.json();
  checkCard(c, a);

  await tools.capture.save('account', result);
  await tools.capture.save('card', page);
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
