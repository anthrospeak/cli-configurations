const url =
  'https://services3.arcgis.com/icrWMv7eBkctFu1f/arcgis/rest/services/ParcelAppraisal_Scpao/FeatureServer/0/query';
const fields =
  'ID,Strap,Locn,Locd,Locs,Loc_Unit,Loc_City,Stcd,SubName,Zoning_1,Zoning_2,Yrbl,Liv_Units,Sale_Amt,Sale_Date,Prv_Sal_Dt,Prv_Sal_Am,Qual_Code,Prv_Qual,LEGAL1';
const where = (id) => "Strap='" + id + "'";
function check(ok, reason) {
  if (!ok) throw Error(reason);
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
const bad =
  /\b(?:UNKNOWN|NOT ASSIGNED|NOT AVAILABLE|UNASSIGNED|UNDETERMINED|NO STREET|NO PHYSICAL ADDRESS|NOT APPLICABLE|UNDEVELOPED|PLACEHOLDER|TBA|PENDING|WITHHELD|ADDRESS NOT|NOT PROVIDED|NA|UNAVAILABLE|TBD|VACANT|NO ADDRESS|NO SITUS|NO NAME|UNNAMED|REDACTED|CONFIDENTIAL|NULL|NONE|N\/A)\b/;
function parcelId(x) {
  check(
    typeof x === 'string' && /^(?!0{10})\d{10}$/.test(x),
    'Expected a ten-digit Sarasota parcel ID string',
  );
  return x;
}
function query(id) {
  return {
    where: [where(id)],
    outFields: [fields],
    returnGeometry: ['false'],
    f: ['json'],
  };
}
function feature(data) {
  check(
    !data.error &&
      !data.exceededTransferLimit &&
      Array.isArray(data.features) &&
      data.features.length === 1,
    'Expected one complete GIS feature',
  );
  const r = data.features[0].attributes;
  check(
    r && fields.split(',').every((k) => Object.hasOwn(r, k)),
    'Incomplete GIS fields',
  );
  return r;
}
function address(number, pre, name, suffix, post, unit, city, zip) {
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      /[A-Z]/.test(name) &&
      !bad.test(name) &&
      !/\b(?:P\.? ?O\.? BOX|POST OFFICE BOX|APT|UNIT|STE)\b|#/.test(name) &&
      !bad.test(city) &&
      /^[A-Z][A-Z '-]*$/.test(city),
    'Missing or invalid property address',
  );
  check(
    !unit ||
      (/^[A-Z0-9][A-Z0-9-]*$/.test(unit) &&
        !bad.test(unit) &&
        !/^0+$/.test(unit)),
    'Invalid unit',
  );
  check(
    [pre, post].every((x) => !x || /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(x)),
    'Ambiguous direction',
  );
  check(
    zip === null || /^34\d{3}$/.test(zip),
    'Missing or invalid physical ZIP',
  );
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix
      ? suffix[0] + suffix.slice(1).toLowerCase()
      : null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    state_code: 'FL',
    county_name: 'Sarasota',
    postal_code: zip,
    plus_four_postal_code: null,
    country_code: 'US',
  };
}
const suffixes = new Set(
  'ALY AVE BLVD CIR CT CV DR HWY LN LOOP PASS PATH PKWY PL PT RD RUN SQ ST TER TRCE TRL WAY WALK XING KY PLZ MNR GLN BND RDG ROW ISLE VW DRS LNDG VIS GRV'.split(
    ' ',
  ),
);
function parseStreet(line, secondary, city, zip) {
  const words = clean(line).split(' ');
  const number = words.shift();
  let unit = clean(secondary).replace(/^(?:UNIT |APT |STE |#)\s*/, '');
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre =
    direction.test(words[0]) && words.length > 2 ? words.shift() : null;
  const last = words.at(-1);
  if (
    last &&
    (/\d/.test(last) || /^(?:APT|UNIT|STE)$/.test(words.at(-2))) &&
    words.length > 1
  ) {
    const candidate = words.pop().replace(/^#/, '');
    if (/^(?:APT|UNIT|STE)$/.test(words.at(-1))) words.pop();
    check(!unit || unit === candidate, 'Conflicting unit');
    check(
      suffixes.has(words.at(-1)) || direction.test(words.at(-1)),
      'Ambiguous unit',
    );
    unit = candidate;
  }
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  check(
    words.length >= 2 && suffixes.has(words.at(-1)),
    'Unrecognized physical street or unit',
  );
  const suffix = words.pop();
  check(
    !words.some((w) => direction.test(w) || /^(UNIT|APT|STE|#)$/.test(w)),
    'Ambiguous street',
  );
  return address(
    number,
    pre,
    words.join(' '),
    suffix,
    post,
    unit,
    clean(city),
    zip,
  );
}
function read(r) {
  const id = parcelId(r.Strap);
  check(
    r.ID === id.slice(0, 4) + '-' + id.slice(4, 6) + '-' + id.slice(6),
    'Conflicting appraisal ID',
  );
  // This layer publishes a situs city and unit but no physical ZIP.
  check(clean(r.Locs) && clean(r.Locn), 'Missing appraisal street');
  const site = parseStreet(
    [r.Locn, r.Locd, r.Locs].map(clean).filter(Boolean).join(' '),
    r.Loc_Unit,
    r.Loc_City,
    null,
  );
  check(
    site.street_number === clean(r.Locn) &&
      site.street_pre_directional_text === (clean(r.Locd) || null),
    'Conflicting street components',
  );
  check(
    r.Sale_Date && (!r.Prv_Sal_Dt || r.Prv_Sal_Dt <= r.Sale_Date),
    'Missing or conflicting dates',
  );
  return { id, site };
}
async function acquireParcel({ input, params, tools }) {
  check(
    Object.keys(params ?? {}).length === 0 &&
      Object.keys(input ?? {}).join() === 'parcel_id',
    'Expected only parcel_id',
  );
  const id = parcelId(input.parcel_id);
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(id),
  });
  check(response.status === 200, 'Sarasota GIS HTTP ' + response.status);
  check(
    read(feature(response.json())).id === id,
    'Returned parcel does not match selector',
  );
  await tools.capture.save('record', response);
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
