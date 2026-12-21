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
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures;
  const request = captures[0]?.request;
  check(
    captures.length === 1 &&
      captures[0].name === 'record' &&
      request.method === 'GET' &&
      request.url === url &&
      input.capture_documents.record,
    'Missing Sarasota capture',
  );
  const r = feature(JSON.parse(await readCapture('record')));
  const { id, site } = read(r);
  const expected = query(id),
    actual = request.multiValueQueryString;
  check(
    Object.keys(actual).length === Object.keys(expected).length &&
      Object.entries(expected).every(
        ([key, value]) => JSON.stringify(actual[key]) === JSON.stringify(value),
      ),
    'Evidence does not match request',
  );
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  async function emit(type, data, key = type) {
    await writeJson(key, data);
    await link(type + '_has_source_http_request', key, 'source_http_request');
    return key;
  }
  await writeJson('source_http_request', request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.record,
  );
  const original_url =
    url +
    '?' +
    Object.entries(expected)
      .map(
        ([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27'),
      )
      .join('&');
  await emit('file', {
    name: 'Sarasota ' + url.split('/').at(-4) + ' ' + id,
    original_url,
  });
  async function property({
    legal,
    year,
    units,
    zoning,
    subdivision,
    kind,
    residential,
    form,
    location,
  }) {
    await emit('property', {
      parcel_identifier: id,
      property_legal_description_text: legal || null,
      property_type: kind,
      property_structure_built_year: year > 0 ? year : undefined,
      build_status: year > 0 ? 'Improved' : undefined,
      number_of_units: units > 0 ? units : undefined,
      property_usage_type: residential ? 'Residential' : undefined,
      structure_form: form,
      zoning: zoning || undefined,
      subdivision: subdivision || undefined,
    });
    await emit('normalized_address', site);
    await emit('location', location);
    for (const [rel, key] of [
      ['address', 'normalized_address'],
      ['location', 'location'],
      ['file', 'file'],
    ])
      await link('property_has_' + rel, 'property', key);
  }
  async function sale(date, amount, index) {
    check(
      Number.isSafeInteger(date) &&
        date >= Date.UTC(1800, 0, 1) &&
        date <= Date.now(),
      'Invalid transfer date',
    );
    check(
      amount === null || (Number.isFinite(amount) && amount >= 0),
      'Invalid recorded consideration',
    );
    const key = await emit(
      'sales_history',
      {
        ownership_transfer_date: new Date(date).toISOString().slice(0, 10),
        purchase_price_amount: amount ?? undefined,
      },
      'sales_history_' + index,
    );
    if (index === 0) await link('property_has_sales_history', 'property', key);
    return key;
  }
  const legal = clean(r.LEGAL1);
  await property({
    legal,
    year: r.Yrbl,
    units: r.Liv_Units,
    zoning: [r.Zoning_1, r.Zoning_2].map(clean).filter(Boolean).join(', '),
    subdivision: r.SubName === 'NOT PART OF A SUBDIVISION' ? null : r.SubName,
    residential: /^0[1-9]/.test(r.Stcd),
    kind: /^04/.test(r.Stcd) ? 'Unit' : r.Yrbl > 0 ? 'Building' : 'LandParcel',
    form: r.Stcd === '0100' ? 'SingleFamilyDetached' : undefined,
    location: {
      township: null,
      range: null,
      section: null,
      lot: /^LOT (\w+)\b/.exec(legal)?.[1] || null,
      block: /\bBLK (\w+)\b/.exec(legal)?.[1] || null,
    },
  });
  // The Sales History group allows a single primary link and a single file link.
  const current = await sale(r.Sale_Date, r.Sale_Amt, 0);
  await link('sales_history_has_file', current, 'file');
  if (r.Prv_Sal_Dt != null) {
    check(
      r.Sale_Date !== r.Prv_Sal_Dt || r.Sale_Amt !== r.Prv_Sal_Am,
      'Indistinguishable transfers',
    );
    await sale(r.Prv_Sal_Dt, r.Prv_Sal_Am, 1);
  } else check(!r.Prv_Sal_Am, 'Previous price without transfer date');
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
