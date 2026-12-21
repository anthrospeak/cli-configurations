const feed = 'residential';
const url =
  'https://services7.arcgis.com/RLKshC6KfXm2kCVy/arcgis/rest/services/ADR_Residential_Permits_All_Years_View/FeatureServer/0/query';
const issue = 'USER_Permit_Issue_Date';
const fields = [
  'USER_Permit_Number',
  issue,
  'USER_Parcel_Number',
  'USER_Address',
  'USER_Permit_Type',
  'USER_Permit_Work_Class',
  'USER_Permit_Status',
  'USER_Permit_Application_Date',
  'USER_Permit_Finaled_Date',
];
function date(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}
function day(t) {
  return Number.isSafeInteger(t) &&
    t >= Date.UTC(1900, 0, 1) &&
    t < Date.UTC(2100, 0, 1)
    ? new Date(t).toISOString().slice(0, 10)
    : null;
}
function number(n) {
  return (
    typeof n === 'string' &&
    /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(n) &&
    n.length <= 48
  );
}
function request(q) {
  return { method: 'GET', url, multiValueQueryString: { ...q, f: ['json'] } };
}
function query(id) {
  return request({
    where: ["USER_Permit_Number='" + id + "'"],
    outFields: [fields.join(',')],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
  });
}
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.USER_Permit_Number === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
// ALTID is the hyphenated county map number used by the parcel seeds.
const pin = (id) =>
  typeof id === 'string' &&
  id.length <= 32 &&
  /^[A-Z0-9]+(?:[. -][A-Z0-9]+)*-[A-Z0-9]+(?:[. -][A-Z0-9]+)*$/.test(id);
const clean = (value) =>
  typeof value === 'string'
    ? value.trim().replace(/\s+/g, ' ').toUpperCase()
    : '';
const suffixes =
  'Rd St Ln Dr Ct Trl Ave Way Cir Pl Blvd Loop Ter Hwy Path Run Trce Pkwy Sq Xing Pt Cv Aly Park Ext Bnd Walk Vw Crk Grv Holw Mnr Mtn Rdg Hl Lndg'.split(
    ' ',
  );
const long = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  DRIVE: 'Dr',
  COURT: 'Ct',
  TRAIL: 'Trl',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  PLACE: 'Pl',
  BOULEVARD: 'Blvd',
  TERRACE: 'Ter',
  HIGHWAY: 'Hwy',
  PARKWAY: 'Pkwy',
  POINT: 'Pt',
  COVE: 'Cv',
  LANDING: 'Lndg',
};
function direction(s) {
  if (/^(N|NE|E|SE|S|SW|W|NW)$/.test(s)) return s;
  return { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' }[s];
}
const invalid =
  /\b(?:BOX|UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|UNAVAILABLE|VACANT|MULTIPLE|VARIOUS|MISSING|NOT AVAILABLE|REDACTED|NA|TBA|UNK|TEST)\b/;
function address(raw, town, postal, unitText) {
  if (
    [raw, town, postal, unitText].some(
      (v) => v != null && (typeof v !== 'string' || /[\r\n]/.test(v)),
    )
  )
    return null;
  const line = clean(raw),
    city = clean(town),
    zip = clean(postal);
  if (
    invalid.test(line) ||
    invalid.test(city) ||
    (city && !/^[A-Z][A-Z '.-]+$/.test(city)) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip))
  )
    return null;
  const match =
    /^(0*[1-9]\d{0,5}[A-Z]?) (.+?)(?: (?:APT |UNIT:? |STE |SUITE |#\s*)([A-Z0-9-]+))?$/.exec(
      line,
    );
  if (!match) return null;
  const [, number, street, inline] = match;
  const separate = clean(unitText).replace(
    /^(?:APT |UNIT:? |STE |SUITE |#\s*)/,
    '',
  );
  const unit = inline || separate;
  if (
    (clean(unitText) && !separate) ||
    /^(?:UNIT|APT|STE|SUITE)$/.test(separate) ||
    (inline && separate && inline !== separate) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        invalid.test(unit) ||
        /^0+$/.test(unit)))
  )
    return null;
  const parts = street.split(' ');
  const pre = direction(parts[0]) || null,
    post = direction(parts.at(-1)) || null;
  if (pre) parts.shift();
  if (post) parts.pop();
  const suffix =
    long[parts.at(-1)] ||
    suffixes.find((s) => s.toUpperCase() === parts.at(-1)) ||
    null;
  if (suffix) parts.pop();
  const name = parts.join(' ');
  const route = /^(?:US |NC )?HWY (\d+[A-Z]?)$/.exec(name);
  if (
    !route &&
    (!suffix ||
      !/^[A-Z][A-Z '.-]*$/.test(name) ||
      /\b(?:APT|UNIT|LOT|STE|SUITE|BLDG|AND|OR|RD|LN|DR|CT|STREET|ROAD)\b/.test(
        name,
      ) ||
      parts.some(direction))
  )
    return null;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Onslow',
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    route_number: route?.[1] || null,
    unit_identifier: unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  };
}
function matches(req, id, url) {
  const expected = query(id),
    q = req?.multiValueQueryString;
  if (
    req?.url !== expected.url ||
    req.method !== 'GET' ||
    req.body != null ||
    req.headers != null ||
    req.json != null ||
    !q ||
    Object.keys(q).length !==
      Object.keys(expected.multiValueQueryString).length ||
    !Object.entries(expected.multiValueQueryString).every(
      ([key, v]) =>
        Array.isArray(q[key]) && q[key].length === 1 && q[key][0] === v[0],
    )
  )
    return false;
  return (
    url ===
    req.url +
      '?' +
      Object.entries(q)
        .map(
          ([key, v]) =>
            key +
            '=' +
            encodeURIComponent(v[0]).replace(/%20/g, '+').replace(/'/g, '%27'),
        )
        .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    caps = archive?.captures;
  if (!Array.isArray(caps) || !ctx.input.capture_documents?.[feed])
    return ctx.block('UNSUPPORTED_ARCHIVE');
  if (caps.length !== 1 || caps[0]?.name !== feed)
    return ctx.reject('INVALID_CAPTURE_SET');
  const req = caps[0].request,
    id = archive.request_identifier;
  if (!number(id) || !matches(req, id, archive.sourceUrl))
    return ctx.reject('PERMIT_REQUEST_MISMATCH');
  let data;
  const raw = await ctx.readCapture(feed);
  try {
    data = JSON.parse(raw);
  } catch {
    return ctx.reject('MALFORMED_CAPTURE');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('SERVICE_UNAVAILABLE');
  if (!exact(data, id)) return ctx.reject('INVALID_PERMIT');
  const a = data.features[0].attributes,
    parcel = a.USER_Parcel_Number;
  if (
    !pin(parcel) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== parcel)
  )
    return ctx.reject('INVALID_PERMIT_PARCEL');
  if (
    [
      'USER_Address',
      'USER_Permit_Type',
      'USER_Permit_Status',
      'USER_Permit_Work_Class',
    ].some((k) => a[k] != null && typeof a[k] !== 'string')
  )
    return ctx.reject('INVALID_PERMIT_TEXT');
  if (!clean(a.USER_Address)) return ctx.skip('NO_SITUS');
  // The residential view uses commas. Commercial records separate street
  // from city with a line break. Neither uses the geocoded match address.
  const rawSite = a.USER_Address.trim().toUpperCase();
  const m =
    /^([^,\r\n]+)(?:,\s*|[\r\n]+)([A-Z '.-]+),\s*NC,?\s+(\d{5}(?:-\d{4})?)$/.exec(
      rawSite,
    );
  const site = m && address(m[1], m[2], m[3]);
  if (!site) return ctx.reject('INVALID_SITUS');
  const applied = day(a.USER_Permit_Application_Date),
    issued = day(a[issue]),
    closed = day(a.USER_Permit_Finaled_Date);
  if (
    !issued ||
    (a.USER_Permit_Application_Date != null &&
      (!applied || applied > issued)) ||
    (a.USER_Permit_Finaled_Date != null && (!closed || closed < issued))
  )
    return ctx.reject('INVALID_PERMIT_DATES');
  const status = clean(a.USER_Permit_Status),
    kind = clean(a.USER_Permit_Type),
    work = clean(a.USER_Permit_Work_Class);
  if (
    !kind.startsWith(feed.toUpperCase() + ' ') ||
    (work && !work.startsWith(feed.toUpperCase() + ' '))
  )
    return ctx.reject('WRONG_PERMIT_TYPE');
  if (status !== 'COMPLETE' && status !== 'ISSUED')
    return ctx.skip('UNCONFIRMED_STATUS');
  if (status === 'ISSUED' && closed) return ctx.reject('CONFLICTING_STATUS');
  const type =
    {
      'RESIDENTIAL SOLAR PANELS': 'Solar',
      'RESIDENTIAL POOL': 'PoolSpaInstallation',
      'COMMERCIAL ADDITION': 'BuildingAddition',
      'RESIDENTIAL ADDITION': 'BuildingAddition',
      'RESIDENTIAL SINGLE FAMILY DWELLING': 'ResidentialConstruction',
      'COMMERCIAL NEW CONSTRUCTION': 'CommercialConstruction',
    }[work] ||
    (/ (?:ACCESSORY|BUILDING|ALTERATION)$/.test(kind)
      ? 'GeneralBuilding'
      : null);
  const action = / ADDITION$/.test(work)
    ? 'Addition'
    : / ALTERATION$/.test(work)
      ? 'Alteration'
      : / NEW CONSTRUCTION$/.test(work)
        ? 'New'
        : null;
  const job = {
    permit_number: id,
    permit_issue_date: issued,
    application_received_date: applied,
    permit_close_date: closed,
    improvement_type: type,
    improvement_status: status === 'COMPLETE' ? 'Completed' : 'Permitted',
    improvement_action: action,
    completion_date: null,
    contractor_type: null,
  };
  let n = 0;
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + ++n });
  const source = 'source_http_request_permit';
  async function put(type, value) {
    await ctx.writeJson(type, value);
    await link(type + '_has_source_http_request', type, source);
    return type;
  }
  const trace = (k, entity, field) =>
    ctx.map(feed, ['features', 0, 'attributes', k], { entity, field });
  trace('USER_Parcel_Number', 'parcel', 'parcel_identifier');
  for (const [k, v] of Object.entries(site))
    if (v && !['country_code', 'county_name'].includes(k))
      trace('USER_Address', 'normalized_address', k);
  for (const [field, k] of Object.entries({
    permit_number: 'USER_Permit_Number',
    permit_issue_date: issue,
    application_received_date: 'USER_Permit_Application_Date',
    permit_close_date: 'USER_Permit_Finaled_Date',
    improvement_status: 'USER_Permit_Status',
    improvement_type:
      type === 'GeneralBuilding'
        ? 'USER_Permit_Type'
        : 'USER_Permit_Work_Class',
    improvement_action: 'USER_Permit_Work_Class',
  }))
    if (job[field] != null) trace(k, 'property_improvement', field);
  await ctx.writeJson(source, req);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents[feed],
  );
  const record = await put('property_improvement', job);
  await link(
    'parcel_has_property_improvement',
    await put('parcel', { parcel_identifier: parcel }),
    record,
  );
  await link(
    'property_improvement_has_address',
    record,
    await put('normalized_address', site),
  );
  await link(
    'property_improvement_has_file',
    record,
    await put('file', {
      name: 'Onslow ' + feed + ' ' + id + '.json',
      original_url: archive.sourceUrl,
    }),
  );
}
