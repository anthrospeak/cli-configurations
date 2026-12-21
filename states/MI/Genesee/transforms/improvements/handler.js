// Two disjoint editions of the county building permit register. The calendar
// field is the data entry date. It cannot establish a day of issuance.
const editions = [
  {
    key: 'archive',
    service: 'Building_Permits_WFL1',
    oid: 'FID',
    date: 'DateInput',
    permit: 'PermitNum',
    parcel: 'ParcelID',
    street: 'Street',
    zip: 'ZipCode',
  },
  {
    key: 'y2020',
    service: 'Building_Permits_2020',
    oid: 'OBJECTID_1',
    date: 'Date_Input',
    permit: 'Permit__',
    parcel: 'Parcel_ID',
    street: 'Road_Stree',
    zip: 'Zip_Code',
  },
];
const url = (e) =>
  'https://services2.arcgis.com/5ckbIY7K9TUKoseK/arcgis/rest/services/' +
  e.service +
  '/FeatureServer/0/query';
const fields = (e) => [
  e.oid,
  e.date,
  e.permit,
  ...(e.key === 'archive' ? ['Permit'] : []),
  e.parcel,
  'Address',
  'Pre',
  e.street,
  'Suffix',
  'City',
  'State',
  e.zip,
  'Category',
];
const validDate = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const validId = (id) => typeof id === 'string' && /^[1-9]\d{0,14}$/.test(id);
function key(s) {
  if (typeof s !== 'string') return null;
  const [tag, id, ...extra] = s.split('-');
  const e = editions.find((item) => item.key === tag);
  return e && validId(id) && !extra.length ? { e, id } : null;
}
// Read the decimal tokens as strings before JSON decoding. Never round identifiers.
function parse(text) {
  return JSON.parse(
    text.replace(
      /("(?:FID|OBJECTID_1|PermitNum|Permit|Permit__)"\s*:\s*)(\d+)(?=\s*[,}])/g,
      '$1"$2"',
    ),
  );
}
function request(e, id, day) {
  return {
    url: url(e),
    method: 'GET',
    multiValueQueryString: {
      where: [e.oid + ' = ' + id + ' AND ' + e.date + " = DATE '" + day + "'"],
      outFields: [fields(e).join(',')],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, e, id, day) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.[e.oid] === id &&
    a[e.date] === Date.parse(day) &&
    Object.keys(a).length === fields(e).length &&
    fields(e).every((k) => Object.hasOwn(a, k))
  );
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid = Symbol('invalid');
function address(number, dir, street, unit, city, state, zip) {
  if (
    [dir, street, unit, city, state].some(
      (s) => s != null && (typeof s !== 'string' || /[\r\n]/.test(s)),
    )
  )
    throw invalid;
  const pre = clean(dir),
    name = clean(street),
    place = clean(city),
    apt = clean(unit),
    postal = zip === 0 ? '' : clean(zip);
  const type = / (\w+)$/.exec(name)?.[1];
  const suffix =
    {
      STREET: 'St',
      AVENUE: 'Ave',
      ROAD: 'Rd',
      COURT: 'Ct',
      DRIVE: 'Dr',
      LANE: 'Ln',
      BOULEVARD: 'Blvd',
      CIRCLE: 'Cir',
      HIGHWAY: 'Hwy',
      PARKWAY: 'Pkwy',
      TRAIL: 'Trl',
      PLACE: 'Pl',
    }[type] ??
    'St Ave Rd Ln Ct Dr Blvd Hwy Cir Pkwy Way Ter Pl Trl Sq Park Run'
      .split(' ')
      .find((t) => t.toUpperCase() === type);
  const base = suffix ? name.slice(0, -type.length - 1) : name;
  if (
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    number > 99999 ||
    number === 99999 ||
    (pre && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(pre)) ||
    !suffix ||
    !/[A-Z]/.test(base) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(base) ||
    /^\d+ /.test(base) ||
    /\b(?:P *O BOX|BLK|BLOCK|LOT|APT|STE|UNIT|SUITE|BLDG|N|E|S|W|NW|NE|SW|SE)\b/.test(
      base.replaceAll('.', ''),
    ) ||
    [base, place, apt].some((v) =>
      /\b(?:NONE|UNASSIGNED|UNKNOWN|VACANT|MISSING|UNAVAILABLE|ADDRESS|TBD|MULTIPLE|NULL|TEST|UNNAMED|N A|NA|UNK|VARIOUS|REDACTED)\b/.test(
        v,
      ),
    ) ||
    (apt && (!/^[A-Z0-9][A-Z0-9-]*$/.test(apt) || /^0+$/.test(apt))) ||
    (place && !/^[A-Z][A-Z '-]+$/.test(place)) ||
    clean(state) !== 'MI' ||
    (postal && !/^48[45]\d{2}$/.test(postal))
  )
    throw invalid;
  return {
    street_number: String(number),
    street_name: base,
    street_suffix_type: suffix,
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    unit_identifier: apt || null,
    city_name: place || null,
    postal_code: postal || null,
    state_code: 'MI',
    country_code: 'US',
    county_name: 'Genesee',
    route_number: null,
    plus_four_postal_code: null,
  };
}
function sameRequest(actual, expected) {
  const q = actual?.multiValueQueryString,
    want = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.body == null &&
    actual.headers == null &&
    actual.json == null &&
    q &&
    Object.keys(q).length === Object.keys(want).length &&
    Object.keys(want).every(
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === want[k][0],
    )
  );
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(
        ([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27'),
      )
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const [capture] = archive.captures;
  if (archive.captures.length !== 1 || capture?.name !== source)
    return ctx.reject('INVALID_CAPTURE_SET');
  const doc = ctx.input.capture_documents?.[source];
  if (!doc) return ctx.block('EMBED_CAPTURES_REQUIRED');
  let data;
  try {
    data = parse(ctx.readCaptureBytes(source).toString());
  } catch {
    return ctx.reject('INVALID_CAPTURE_JSON');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('TEMPORARY_SERVICE_ERROR');
  let record;
  try {
    record = verify(ctx, archive.request_identifier, capture.request, data);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    throw e;
  }
  if (record.skip) return ctx.skip(record.skip);
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to });
  const trace = (k, entity, field) =>
    ctx.map(source, ['features', 0, 'attributes', k], { entity, field });
  const requestName = 'source_http_request';
  async function entity(type, obj, name = type) {
    await ctx.writeJson(name, obj);
    await link(type + '_has_source_http_request', name, requestName);
    return name;
  }
  await ctx.writeJson(requestName, capture.request);
  await link('source_http_request_has_source_document', requestName, doc);
  await write(ctx, record, entity, link, trace);
}
const source = 'permit';
function verify(ctx, requestId, req, data) {
  const row = key(requestId),
    day = /DATE '(\d{4}-\d\d-\d\d)'$/.exec(
      req?.multiValueQueryString?.where?.[0],
    )?.[1];
  if (!row || !validDate(day)) throw invalid;
  const { e, id } = row;
  if (!sameRequest(req, request(e, id, day)) || !exact(data, e, id, day))
    throw invalid;
  const a = data.features[0].attributes;
  if (a.Address === null || a.Address === 0)
    return { skip: 'NO_NUMBERED_SITE' };
  if (
    [a[e.street], a.Suffix, a.Category, a[e.parcel]].some(
      (x) => x != null && typeof x !== 'string',
    )
  )
    throw invalid;
  if (
    !clean(a[e.street]) ||
    !clean(a.Suffix) ||
    /[\r\n]/.test(a[e.street] + a.Suffix)
  )
    throw invalid;
  const site = address(
    a.Address,
    a.Pre,
    [clean(a[e.street]), clean(a.Suffix)].filter(Boolean).join(' '),
    null,
    a.City,
    a.State,
    a[e.zip],
  );
  const pin = a[e.parcel];
  if (
    clean(pin) &&
    (!/^(?:25-)?\d{2}-\d{2}-\d{3}-\d{3}$/.test(pin) ||
      !/[1-9]/.test(pin.replace(/^25-/, '')))
  )
    throw invalid;
  const number = a[e.permit];
  if (number == null || number === '0') return { skip: 'NO_PERMIT_NUMBER' };
  if (
    !validId(number) ||
    (e.key === 'archive' &&
      a.Permit != null &&
      a.Permit !== '0' &&
      a.Permit !== number)
  )
    throw invalid;
  const category = clean(a.Category);
  const demo = /^DEMOLITION(?: |$)/.test(category);
  const type = demo
    ? 'Demolition'
    : ['SINGLE FAMILY', 'MULTI FAMILY'].includes(category)
      ? 'ResidentialConstruction'
      : category === 'COMMERCIAL'
        ? 'CommercialConstruction'
        : null;
  const job = {
    permit_number: number,
    improvement_type: type,
    improvement_action: demo ? 'Remove' : null,
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  };
  const file = {
    name: 'Genesee County building permit ' + number,
    original_url: href(req),
    document_type: 'BuildingPermit',
  };
  return { e, job, site, file, pin: clean(pin) ? pin : null };
}
async function write(ctx, { e, job, site, file, pin }, entity, link, trace) {
  for (const [field, k] of Object.entries({
    street_number: 'Address',
    street_pre_directional_text: 'Pre',
    street_name: e.street,
    street_suffix_type: 'Suffix',
    city_name: 'City',
    state_code: 'State',
    postal_code: e.zip,
  }))
    if (site[field]) trace(k, 'normalized_address', field);
  trace(e.permit, 'property_improvement', 'permit_number');
  for (const field of ['improvement_action', 'improvement_type'])
    if (job[field]) trace('Category', 'property_improvement', field);
  const root = await entity('property_improvement', job);
  await link(
    'property_improvement_has_address',
    root,
    await entity('normalized_address', site),
  );
  await link('property_improvement_has_file', root, await entity('file', file));
  if (pin) {
    trace(e.parcel, 'parcel', 'parcel_identifier');
    await link(
      'parcel_has_property_improvement',
      await entity('parcel', { parcel_identifier: pin }),
      root,
    );
  }
}
