// Union County — Parcel Live (May 2023 snapshot). CAMANO is the fixed-width, compact form of the county APN.
const validPin = (id) => typeof id === 'string' && /^\d{2}-\d{7}\.\d{4}$/.test(id);
const compact = (id) => id.replace(/[-.]/g, '');
const capture = 'transfers';
const url =
  'https://services8.arcgis.com/j17GeHltWTMGRCBN/arcgis/rest/services/Parcel_Live/FeatureServer/0/query';
const fields = 'CAMANO,Address,houseNumber,StreetName,city,state,zip,ZipCode,SaleDate';
const query = (id) => ({
  where: ["CAMANO='" + compact(id) + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id) {
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.features) &&
    data.features.length === 1 &&
    data.features[0]?.attributes?.CAMANO === compact(id) &&
    Object.keys(data.features[0].attributes).length === fields.split(',').length &&
    fields.split(',').every((k) => Object.hasOwn(data.features[0].attributes, k))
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

const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '');
function situs(a) {
  const number = a.houseNumber,
    line = clean(a.Address),
    road = clean(a.StreetName);
  const city = clean(a.city),
    state = clean(a.state),
    zip = clean(a.zip),
    plus = '';
  if (clean(a.ZipCode) !== [city, state, zip].join(' ')) return null;

  if (
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    number > 999999 ||
    line !== number + ' ' + road ||
    state !== 'OH' ||
    !/^[A-Z][A-Z .'-]*$/.test(city) ||
    /^(UNKNOWN|NONE|NULL|TBD|NA|UNASSIGNED)$/.test(city) ||
    !/^\d{5}$/.test(zip) ||
    zip === '00000' ||
    (plus && !/^\d{4}$/.test(plus))
  )
    return null;
  const tokens = road.split(' ');
  const unit = /^(?:APT|UNIT|STE|SUITE|#) ([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(
    tokens.slice(-2).join(' '),
  );
  if (unit && /^(0+|UNKNOWN|NONE|TBD|NULL|UNIT|APT)$/.test(unit[1])) return null;
  if (unit) tokens.splice(-2);
  // S R and U S are split route abbreviations, not compass directions.
  const route =
    /^(?:(N|S|W|E|NE|NW|SE|SW) )?(S R|SR|ST RT|STATE ROUTE|U S|US|US ROUTE) (\d+[A-Z]?)(?: (N|S|W|E|NE|NW|SE|SW))?$/.exec(
      tokens.join(' '),
    );
  let street, pre, post, type;
  if (route) {
    pre = route[1];
    post = route[4];
    street = (route[2].startsWith('S') ? 'SR ' : 'US ') + route[3];
  } else {
    if (direction.test(tokens.at(-1))) post = tokens.pop();
    type = suffix(tokens.pop());
    if (!type) return null;
    if (direction.test(tokens[0])) pre = tokens.shift();
    street = tokens.join(' ');
    if (
      !/^(?:[A-Z][A-Z '-]*|\d+(?:ST|ND|RD|TH))$/.test(street) ||
      /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|VACANT|BOX|APT|SUITE|STE|UNIT|BLDG|AND|OR)\b/.test(
        street,
      )
    )
      return null;
  }
  return {
    street_number: String(number),
    street_name: street,
    street_suffix_type: type ?? null,
    street_pre_directional_text: pre ?? null,
    street_post_directional_text: post ?? null,
    unit_identifier: unit?.[1] ?? null,
    route_number: route?.[3] ?? null,
    city_name: city,
    county_name: 'Union',
    state_code: state,
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: plus || null,
  };
}
export async function handler(ctx) {
  const list = ctx.input?.captures?.captures;
  if (!Array.isArray(list) || list.length !== 1 || list[0]?.name !== capture)
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.[capture]) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const request = list[0].request;
  const q = request?.multiValueQueryString;
  const id = requestPin(q);
  if (
    !validPin(id) ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url'
  )
    return ctx.reject('INVALID_REQUEST');
  const archiveId = ctx.input.captures.request_identifier;
  if (archiveId != null && archiveId !== id) return ctx.reject('CONFLICTING_REQUEST_ID');
  const expected = query(id);
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    return ctx.reject('INVALID_QUERY');
  const raw = await ctx.readCapture(capture);
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_JSON');
    throw error;
  }
  if (!validResponse(data, id)) return ctx.reject('INVALID_PARCEL_RESPONSE');
  return transform(ctx, request, id, data);
}
function requestPin(q) {
  const match = /^CAMANO='(\d{2})(\d{7})(\d{4})'$/.exec(q?.where?.[0]);
  return match && match[1] + '-' + match[2] + '.' + match[3];
}
async function transform(ctx, request, id, data) {
  const { attributes: a } = data.features[0];
  const { x, y } = data.features[0].centroid ?? {};
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -84 || x > -82 || y < 40 || y > 41)
    return ctx.reject('INVALID_CENTROID');
  const site = situs(a);
  if (!site) return ctx.reject('INVALID_SITUS');
  // A single GIS sale date gives no evidence of price, instrument or sale type.
  // Layer time reference is UTC. Values include time of day. Bound the
  // calendar date by the source data edit on May 22, 2023.
  const ms = a.SaleDate;
  if (ms === null) return ctx.skip('NO_TRANSFER_DATE');
  if (
    !Number.isSafeInteger(ms) ||
    Math.floor(ms / 86400000) === 0 ||
    ms < Date.UTC(1900, 0, 2) ||
    ms >= Date.UTC(2023, 4, 23)
  )
    return ctx.reject('INVALID_TRANSFER_DATE');
  const date = new Date(ms).toISOString().slice(0, 10);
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
  ctx.map(capture, ['features', 0, 'centroid', 'x'], { entity: 'location', field: 'longitude' });
  ctx.map(capture, ['features', 0, 'centroid', 'y'], { entity: 'location', field: 'latitude' });
  trace('CAMANO', 'property', 'parcel_identifier');
  const components = {
    street_number: 'houseNumber',
    city_name: 'city',
    state_code: 'state',
    postal_code: 'zip',
  };
  for (const [field, value] of Object.entries(site))
    if (value != null && !['county_name', 'country_code'].includes(field))
      trace(components[field] ?? 'Address', 'normalized_address', field);
  await ctx.writeJson(source, request);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents[capture],
  );
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      longitude: x,
      latitude: y,
      section: null,
      range: null,
      township: null,
      block: null,
      lot: null,
    }),
  );
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Union County — Parcel Live (May 2023 snapshot)',
      original_url: 'https://www.arcgis.com/home/item.html?id=fc142d0900fa4834b122729421aa6992',
    }),
  );
  trace('SaleDate', 'sales_history', 'ownership_transfer_date');
  await entity('sales_history', { ownership_transfer_date: date });
  await link('property_has_sales_history', 'property', 'sales_history');
  await link('sales_history_has_file', 'sales_history', 'file');
}
