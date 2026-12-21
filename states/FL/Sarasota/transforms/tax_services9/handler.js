const url =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query';
const fields =
  'CO_NO,PARCEL_ID,PARCELNO,ASMNT_YR,DOR_UC,JV,AV_NSD,TV_NSD,TV_SD,AV_SD,LND_VAL,SPEC_FEAT_,JV_HMSTD,AV_HMSTD,ACT_YR_BLT,NO_BULDNG,NO_RES_UNT,S_LEGAL,TWN,RNG,SEC,PHY_ADDR1,PHY_ADDR2,PHY_CITY,PHY_ZIPCD';
const where = (id) => "CO_NO=68 AND PARCEL_ID='" + id + "'";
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
  const id = parcelId(r.PARCEL_ID);
  check(r.CO_NO === 68 && r.PARCELNO === id, 'County or parcel mismatch');
  const site = parseStreet(
    r.PHY_ADDR1,
    r.PHY_ADDR2,
    r.PHY_CITY,
    clean(r.PHY_ZIPCD),
  );
  check(
    !clean(r.PHY_ADDR2) ||
      /^(?:(?:UNIT |APT |STE |#)\s*)?[A-Z0-9-]*\d[A-Z0-9-]*$/.test(
        clean(r.PHY_ADDR2),
      ),
    'Ambiguous second address line',
  );
  check(
    Number.isInteger(r.ASMNT_YR) &&
      r.ASMNT_YR >= 1900 &&
      r.ASMNT_YR <= new Date().getUTCFullYear() + 1,
    'Missing assessment year',
  );
  check(
    [
      r.JV,
      r.LND_VAL,
      r.SPEC_FEAT_,
      r.AV_NSD,
      r.TV_NSD,
      r.AV_SD,
      r.TV_SD,
      r.AV_HMSTD,
      r.JV_HMSTD,
    ].every((x) => Number.isFinite(x) && x >= 0) &&
      r.TV_NSD <= r.AV_NSD &&
      r.TV_SD <= r.AV_SD &&
      r.AV_HMSTD <= r.JV_HMSTD,
    'Missing or conflicting assessment',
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
  const legal = clean(r.S_LEGAL);
  await property({
    legal,
    year: r.ACT_YR_BLT,
    units: r.NO_RES_UNT,
    residential: [
      '001',
      '002',
      '003',
      '004',
      '005',
      '006',
      '007',
      '008',
      '009',
    ].includes(r.DOR_UC),
    kind:
      r.DOR_UC === '004'
        ? 'Unit'
        : r.DOR_UC === '002'
          ? 'ManufacturedHome'
          : r.NO_BULDNG > 0
            ? 'Building'
            : 'LandParcel',
    location: {
      township: clean(r.TWN) || null,
      range: clean(r.RNG) || null,
      section: clean(r.SEC) || null,
      block: /\bBLK (\w+)\b/.exec(legal)?.[1] || null,
      lot: /^LOT (\w+)\b/.exec(legal)?.[1] || null,
    },
  });
  // DOR just value includes land and separately valued special features.
  const residual = r.JV - r.LND_VAL - r.SPEC_FEAT_;
  await emit('tax', {
    tax_year: r.ASMNT_YR,
    property_land_amount: r.LND_VAL,
    property_market_value_amount: r.JV,
    property_assessed_value_amount: r.AV_NSD,
    property_taxable_value_amount: r.TV_NSD,
    school_taxable_value_amount: r.TV_SD,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_building_amount:
      r.NO_BULDNG > 0 && residual >= 0 ? residual : null,
    property_exemption_amount: r.AV_NSD - r.TV_NSD,
    homestead_cap_loss_amount:
      r.JV_HMSTD > 0 ? r.JV_HMSTD - r.AV_HMSTD : undefined,
  });
  await link('property_has_tax', 'property', 'tax');
  await link('tax_has_file', 'tax', 'file');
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
