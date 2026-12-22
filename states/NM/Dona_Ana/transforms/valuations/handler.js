const required = ['values'];
const clean = (v) =>
  typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '';
const dirs = /^(N|S|W|E|NE|NW|SE|SW)$/;
const suffixes =
  'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pkwy Pl Plz Rd St Ter Trl Way'.split(' ');
function address(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) throw invalid;
  const line = clean(value);
  if (
    /\b(?:NO ADDRESS|NO NAME|VACANT|UNNAMED|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNADDRESSED|NONE|VARIOUS|MULTIPLE|PENDING|TBD|TBA|N A|NULL|UNK|ADDRESS|PO BOX|P O BOX|TEST|X+)\b/.test(
      line.replaceAll('.', ''),
    )
  )
    throw invalid;
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = marker.exec(line)?.[1] ?? null;
  const words = line.replace(marker, '').split(' ');
  const number = words.shift();
  const pre = dirs.test(words[0]) ? words.shift() : null;
  const post = dirs.test(words.at(-1)) ? words.pop() : null;
  const last = words.at(-1);
  const suffix =
    last === 'PLAZA' ? 'Plz' : suffixes.find((s) => s.toUpperCase() === last);
  if (suffix) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:PARCEL|LOT|BLDG|UNIT|TRLR|APT|STE|SUITE|SPACE|BOX|N|S|W|E|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (unit && /^0+$/.test(unit))
  )
    throw invalid;
  // Both Las Cruces layers give street lines only. Never use mailing locality fields.
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    county_name: 'Doña Ana',
    state_code: 'NM',
    country_code: 'US',
  };
}
function traceAddress(site, trace, key) {
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
  ])
    if (site[field]) trace(key, 'normalized_address', field);
}
function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.body == null &&
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

const invalid = Symbol('invalid'),
  transient = Symbol('transient');
function evidence(ctx, name, expected) {
  const capture = ctx.input.captures.captures.find((c) => c.name === name);
  if (!sameRequest(capture?.request, expected)) throw invalid;
  const text = ctx.readCaptureBytes(name).toString();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) throw transient;
  if (!data || data.error || data.exceededTransferLimit) throw invalid;
  return data;
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const names = archive.captures.map((c) => c?.name).sort();
  if (
    names.length !== required.length ||
    names.some((n, i) => n !== required[i])
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (names.some((n) => !ctx.input.capture_documents?.[n]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  let record;
  try {
    record = verify(ctx, archive);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    if (e === transient) return ctx.retry('SOURCE_TEMPORARY');
    throw e;
  }
  if (!record) return ctx.skip('NO_VALUATION');
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const req = (n) => 'source_http_request_' + n;
  for (const c of archive.captures) {
    await ctx.writeJson(req(c.name), c.request);
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    );
  }
  async function entity(type, value, source = required[0], name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, req(source));
    return name;
  }
  await write(ctx, record, entity, link);
}

// City of Las Cruces property value comparison. Field suffixes are not chronological.
// Verify the year labels in the actual response before publishing any valuation.
const url =
  'https://services1.arcgis.com/ejcbAsQEUUGWEyzb/arcgis/rest/services/All_Properties_Value_Difference__2017_to_2024__Updated_WFL1/FeatureServer/2/query';
const years = [
  [2017, '_12_13_14_15'],
  [2018, '_12_13_14_15_16'],
  [2019, '_12_13_14_15_16_17'],
  [2020, '_12_13_14'],
  [2021, '_12_13'],
  [2022, '_12'],
  [2023, '_1'],
  [2024, ''],
];
const fields = [
  'PARCELNUMB',
  'SITUSADDRS',
  'SUBNAME',
  'BLOCK',
  'LOT',
  'TOWNSHIP',
  'RNGE',
  'SECTION',
  'TOTALACRES',
  'TOTALSQFT',
  ...years.flatMap(([, s]) => ['BLDGVALUE' + s, 'LANDVALUE' + s]),
];
const isParcel = (id) =>
  typeof id === 'string' && /^(?!0{13}$)\d{13}$/.test(id);
function request(id) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["PARCELNUMB='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function parcel(ctx, archive) {
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const id =
    archive.request_identifier ?? /^PARCELNUMB='(\d{13})'$/.exec(where)?.[1];
  if (
    !isParcel(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  const req = request(id),
    data = evidence(ctx, 'values', req);
  const row = data.features?.[0],
    a = row?.attributes;
  if (
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.PARCELNUMB !== id ||
    Object.keys(a).length !== fields.length ||
    !fields.every((k) => Object.hasOwn(a, k))
  )
    throw invalid;
  const site = address(a.SITUSADDRS);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  for (const key of ['SUBNAME', 'LOT', 'BLOCK', 'RNGE', 'TOWNSHIP'])
    if (a[key] != null && typeof a[key] !== 'string') throw invalid;
  const text = (v) => v?.trim() || null;
  if (text(a.SUBNAME)) property.subdivision = text(a.SUBNAME);
  const location = {
    lot: text(a.LOT),
    block: text(a.BLOCK),
    township: text(a.TOWNSHIP),
    range: text(a.RNGE),
    section:
      Number.isInteger(a.SECTION) && a.SECTION >= 1 && a.SECTION <= 36
        ? String(a.SECTION)
        : null,
  };
  return {
    id,
    a,
    site,
    property,
    location,
    data,
    row,
    file: {
      name: 'Las Cruces property values 2017-2024 ' + id,
      original_url: href(req),
      file_format: null,
    },
  };
}
async function writeParcel(
  ctx,
  { property, location, site, file },
  entity,
  link,
) {
  const trace = (key, entity, field) =>
    ctx.map('values', ['features', 0, 'attributes', key], { entity, field });
  trace('PARCELNUMB', 'property', 'parcel_identifier');
  if (property.subdivision) trace('SUBNAME', 'property', 'subdivision');
  for (const [k, f] of [
    ['LOT', 'lot'],
    ['BLOCK', 'block'],
    ['TOWNSHIP', 'township'],
    ['RNGE', 'range'],
    ['SECTION', 'section'],
  ])
    if (location[f]) trace(k, 'location', f);
  traceAddress(site, trace, 'SITUSADDRS');
  await entity('property', property);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );
  if (Object.values(location).some(Boolean))
    await link(
      'property_has_location',
      'property',
      await entity('location', location),
    );
  await link('property_has_file', 'property', await entity('file', file));
  return trace;
}
function verify(ctx, archive) {
  const record = parcel(ctx, archive),
    { a, data } = record;
  if (!Array.isArray(data.fields)) throw invalid;
  record.taxes = [];
  for (const [year, suffix] of years) {
    const building = 'BLDGVALUE' + suffix,
      land = 'LANDVALUE' + suffix;
    for (const [key, label] of [
      [building, 'Building'],
      [land, 'Land'],
    ]) {
      const meta = data.fields.filter((f) => f?.name === key);
      if (meta.length !== 1 || meta[0].alias !== year + ' ' + label + ' Value')
        throw invalid;
      if (a[key] !== null && (!Number.isSafeInteger(a[key]) || a[key] < 0))
        throw invalid;
    }
    // No evidence of a valuation when both components are blank or zero.
    if (!a[building] && !a[land]) continue;
    const tax = {
      tax_year: year,
      property_building_amount: a[building],
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (a[land] !== null) tax.property_land_amount = a[land];
    record.taxes.push({ building, land, tax });
  }
  return record.taxes.length ? record : null;
}
async function write(ctx, record, entity, link) {
  await writeParcel(ctx, record, entity, link);
  for (const { building, land, tax } of record.taxes) {
    const name = 'tax_' + tax.tax_year;
    for (const [key, field] of [
      [building, 'property_building_amount'],
      [land, 'property_land_amount'],
    ])
      if (tax[field] != null)
        ctx.map('values', ['features', 0, 'attributes', key], {
          entity: name,
          class: 'tax',
          field,
        });
    ctx.map(
      'values',
      [
        'fields',
        record.data.fields.findIndex((f) => f.name === building),
        'alias',
      ],
      { entity: name, class: 'tax', field: 'tax_year' },
    );
    await link(
      'property_has_tax',
      'property',
      await entity('tax', tax, 'values', name),
    );
    await link('tax_has_file', name, 'file');
  }
}
