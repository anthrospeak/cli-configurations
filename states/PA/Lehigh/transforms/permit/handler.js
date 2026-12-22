// Allentown EnerGov building permits. ISSUEDATE is a UTC calendar date.
// Do not bind work to OBJECTID, which may change on refresh.
const capture = 'permits';
const url =
  'https://services1.arcgis.com/WUqVDRuvIiIiH2Pl/arcgis/rest/services/EnerGov_Building_Permits_Current/FeatureServer/0/query';
const fields =
  'PERMITNUMBER,TYPE,WORKCLASS,APPLYDATE,ISSUEDATE,STATUSNAME,ADDRESSLINE1,PREDIRECTION,ADDRESSLINE2,STREETTYPE,POSTDIRECTION,UNITORSUITE,CITY,STATE,POSTALCODE,PARCELNUMBER';

const validAccount = (id) => typeof id === 'string' && /^(?!0+$)[0-9]{9}$/.test(id);
function exact(obj, fields) {
  return obj && Object.keys(obj).sort().join() === fields.split(',').sort().join();
}
function single(data, fields) {
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    exact(data.features[0]?.attributes, fields)
  );
}

const validPermit = (id) =>
  typeof id === 'string' && /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(id) && id.length <= 64;
const day = (ms) =>
  Number.isSafeInteger(ms) && ms >= Date.UTC(1900, 0, 1) && ms <= Date.now()
    ? new Date(ms).toISOString().slice(0, 10)
    : null;
function validDate(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
const query = (id, issued) => ({
  where: ["PERMITNUMBER='" + id + "' AND ISSUEDATE=DATE '" + issued + "'"],
  outFields: [fields],
  returnGeometry: ['false'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id, issued) {
  if (!single(data, fields)) return false;
  const a = data.features[0].attributes;
  return (
    a.PERMITNUMBER === id &&
    day(a.ISSUEDATE) === issued &&
    a.ISSUEDATE % 86400000 === 0 &&
    validAccount(a.PARCELNUMBER)
  );
}
const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/;
const suffixes =
  'St Rd Ave Ln Dr Ct Cir Ter Blvd Way Pl Hwy Trl Pkwy Sq Loop Run Xing Row Hts Plz Pt Aly Cv Pike Rdg Grv Mnr Park Walk Lk Trce Path Ext Byp Crk'.split(
    ' ',
  );
function suffix(value) {
  const full = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    TERRACE: 'TER',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    HIGHWAY: 'HWY',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
  };
  return suffixes.find((s) => s.toUpperCase() === (full[value] || value));
}

function situs(a) {
  const values = [
    a.ADDRESSLINE1,
    a.ADDRESSLINE2,
    a.PREDIRECTION,
    a.POSTDIRECTION,
    a.STREETTYPE,
    a.UNITORSUITE,
    a.CITY,
    a.POSTALCODE,
  ];
  if (values.some((v) => v != null && typeof v !== 'string') || a.STATE !== 'PA') return null;
  const [number, street, pre, post, type, unit, city, zip] = values.map(
    (v) => v?.trim().toUpperCase() || null,
  );
  const code = zip && /^(\d{5})(?:-?(\d{4}))?$/.exec(zip);
  if (
    !number ||
    !/^[1-9]\d{0,5}(?:\.5|[A-Z])?$/.test(number) ||
    !street ||
    !/^(?:[A-Z][A-Z '-]*|\d+(?:ST|ND|RD|TH))$/.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|TBD|VACANT|BOX|APT|SUITE|STE|UNIT|BLDG|AND|OR|VARIOUS|MULTIPLE|UNAVAILABLE|NO NAME|NO STREET|NOT ASSIGNED|NA)\b/.test(
      street,
    ) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    !type ||
    !suffix(type) ||
    (unit &&
      (!/^[A-Z0-9]+(?:[- ][A-Z0-9]+)*$/.test(unit) ||
        /^(?:0+|NONE|TBD|UNK|UNKNOWN|NULL|NA)$/.test(unit))) ||
    (zip && (!code || code[1] === '00000')) ||
    (city && city !== 'ALLENTOWN')
  )
    return null;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix(type),
    unit_identifier: unit,
    city_name: city,
    postal_code: code?.[1] ?? null,
    plus_four_postal_code: code?.[2] ?? null,
    route_number: null,
    state_code: a.STATE,
    county_name: 'Lehigh',
    country_code: 'US',
  };
}
export async function handler(ctx) {
  const list = ctx.input?.captures?.captures;
  if (!Array.isArray(list) || list.length !== 1 || list[0]?.name !== capture)
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.[capture]) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const request = list[0].request;
  const q = request?.multiValueQueryString;
  const id = ctx.input.captures.request_identifier;
  const issued = /ISSUEDATE=DATE '([^']+)'$/.exec(q?.where?.[0])?.[1];
  if (
    !validPermit(id) ||
    !validDate(issued) ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url'
  )
    return ctx.reject('INVALID_REQUEST');
  const expected = query(id, issued);
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    return ctx.reject('INVALID_QUERY');
  const encode = (s) => encodeURIComponent(s).replace(/'/g, '%27').replace(/%20/g, '+');
  const full =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => encode(k) + '=' + encode(v[0]))
      .join('&');
  if (ctx.input.captures.sourceUrl !== full) return ctx.reject('SOURCE_URL_CONFLICT');
  const raw = await ctx.readCapture(capture);
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_JSON');
    throw error;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('SOURCE_TEMPORARY');
  if (!validResponse(data, id, issued)) return ctx.reject('INVALID_PERMIT_RESPONSE');
  return transform(ctx, request, id, data);
}

async function transform(ctx, request, id, data) {
  const a = data.features[0].attributes,
    site = situs(a);
  if (!site) return ctx.reject('INVALID_PERMIT_SITE');
  const applied = day(a.APPLYDATE),
    issued = day(a.ISSUEDATE);
  if (a.APPLYDATE !== null && (!applied || applied > issued))
    return ctx.reject('INVALID_APPLICATION_DATE');
  if (a.TYPE !== 'Building' || !['Commercial', 'Residential'].includes(a.WORKCLASS))
    return ctx.reject('UNVERIFIED_WORK_CLASS');
  if (a.STATUSNAME !== null && typeof a.STATUSNAME !== 'string')
    return ctx.reject('INVALID_STATUS');
  const status =
    new Map([
      ['Issued', 'Permitted'],
      ['Complete', 'Completed'],
      ['Cancelled', 'Cancelled'],
      ['On Hold', 'OnHold'],
    ]).get(a.STATUSNAME) ?? null;
  const improvement = {
    permit_number: id,
    permit_issue_date: issued,
    application_received_date: applied,
    improvement_type:
      a.WORKCLASS === 'Residential' ? 'ResidentialConstruction' : 'CommercialConstruction',
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
  };
  const trace = (key, entity, field) =>
    ctx.map(capture, ['features', 0, 'attributes', key], { entity, field });
  const source = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to });
  async function entity(type, value, index = '') {
    const name = type + index;
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }

  for (const [key, field] of [
    ['ADDRESSLINE1', 'street_number'],
    ['PREDIRECTION', 'street_pre_directional_text'],
    ['ADDRESSLINE2', 'street_name'],
    ['STREETTYPE', 'street_suffix_type'],
    ['POSTDIRECTION', 'street_post_directional_text'],
    ['UNITORSUITE', 'unit_identifier'],
    ['CITY', 'city_name'],
    ['POSTALCODE', 'postal_code'],
    ['POSTALCODE', 'plus_four_postal_code'],
    ['STATE', 'state_code'],
  ]) {
    if (site[field]) trace(key, 'normalized_address', field);
  }
  for (const [key, field] of [
    ['PERMITNUMBER', 'permit_number'],
    ['ISSUEDATE', 'permit_issue_date'],
    ['WORKCLASS', 'improvement_type'],
    ['APPLYDATE', 'application_received_date'],
    ['STATUSNAME', 'improvement_status'],
  ]) {
    if (improvement[field]) trace(key, 'property_improvement', field);
  }
  for (const name of ['parcel', 'property']) trace('PARCELNUMBER', name, 'parcel_identifier');
  trace('PARCELNUMBER', 'property', 'property_type');
  await ctx.writeJson(source, request);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents[capture],
  );
  await entity('property_improvement', improvement);
  await link(
    'property_improvement_has_address',
    'property_improvement',
    await entity('normalized_address', site),
  );
  await link(
    'property_improvement_has_file',
    'property_improvement',
    await entity('file', {
      name: 'Allentown EnerGov ' + id,
      document_type: 'BuildingPermit',
      original_url: ctx.input.captures.sourceUrl,
    }),
  );
  await entity('parcel', { parcel_identifier: a.PARCELNUMBER });
  await entity('property', {
    parcel_identifier: a.PARCELNUMBER,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  });
  await link('property_has_property_improvement', 'property', 'property_improvement');
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement');
}
