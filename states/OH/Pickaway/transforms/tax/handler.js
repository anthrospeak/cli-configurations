// Pickaway County GIS, public parcel_joined polygons. Preserve the formatted APN.
const validPin = (id) => typeof id === 'string' && /^[A-Z]\d{2}-\d-\d{3}-\d{2}-\d{3}-\d{2}$/.test(id);
const capture = 'parcels';
const url =
  'https://services6.arcgis.com/FhJ42byMw3LmPYCN/arcgis/rest/services/parcel_joined/FeatureServer/0/query';
const fields = 'Parcel,Parcel2,PPAddress,PPAcres,PPClassCode,PPClassNumber,PPYearBuilt,PPLivingArea,PPSaleDate,PPLandValue,PPImprValue,PPTotalValue';
const query = (id) => ({
  where: ["Parcel='" + id + "'"],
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
    data.features[0]?.attributes?.Parcel === id &&
    data.features[0].attributes.Parcel2 === id.replace(/-/g, '') &&
    Object.keys(data.features[0].attributes).sort().join() === fields.split(',').sort().join()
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
// The combined site line ends in OH. Require a single numbered site and
// consume all tokens, including explicit unit, directional and route evidence.
function situs(value) {
  if (typeof value !== 'string') return null;
  const line = value.trim().toUpperCase().replace(/\s+/g, ' ');
  const match = /^(0*[1-9]\d*[A-Z]?(?: 1\/2)?) (.+?) OH$/.exec(line);
  if (!match) return null;
  const tokens = match[2].split(' ');
  const unit = /^(?:APT|UNIT|STE|SUITE|#) ([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(tokens.slice(-2).join(' '));
  if (unit) tokens.splice(-2);
  // S R and U S are split route abbreviations, not compass directions.
  const route = /^(?:(N|S|W|E|NE|NW|SE|SW) )?(S R|SR|STATE ROUTE|U S|US|US ROUTE) (\d+[A-Z]?)(?: (N|S|W|E|NE|NW|SE|SW))?$/.exec(tokens.join(' '));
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
      /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|VACANT|BOX|APT|SUITE|STE|UNIT|BLDG|AND|OR)\b/.test(street)
    ) return null;
  }
  return {
    street_number: match[1],
    street_name: street,
    street_suffix_type: type ?? null,
    street_pre_directional_text: pre ?? null,
    street_post_directional_text: post ?? null,
    unit_identifier: unit?.[1] ?? null,
    route_number: route?.[3] ?? null,
    city_name: null,
    county_name: 'Pickaway',
    state_code: 'OH',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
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
const requestPin = (q) => /^Parcel='([^']+)'$/.exec(q?.where?.[0])?.[1];
async function transform(ctx, request, id, data) {
  const { attributes: a } = data.features[0];
  const { x, y } = data.features[0].centroid ?? {};
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -84 || x > -82 || y < 39 || y > 40)
    return ctx.reject('INVALID_CENTROID');
  const site = situs(a.PPAddress);
  if (!site) return ctx.reject('INVALID_SITUS');
  // Retain only the two named valuation components. Total is a check,
  // not evidence of a market or assessed basis, tax bill or tax year.
  const values = [a.PPLandValue, a.PPImprValue, a.PPTotalValue];
  if (values.every((n) => n === null)) return ctx.skip('NO_VALUATION');
  if (!values.every((n) => Number.isSafeInteger(n) && n >= 0) ||
      a.PPLandValue + a.PPImprValue !== a.PPTotalValue)
    return ctx.reject('INCONSISTENT_VALUATION');
  if (!a.PPTotalValue) return ctx.skip('ZERO_VALUATION');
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
  trace('Parcel', 'property', 'parcel_identifier');
  for (const [field, value] of Object.entries(site))
    if (value != null && !['county_name', 'country_code'].includes(field))
      trace('PPAddress', 'normalized_address', field);
  await ctx.writeJson(source, request);
  await link('source_http_request_has_source_document', source, ctx.input.capture_documents[capture]);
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
      longitude: x, latitude: y, section: null, range: null, township: null, block: null, lot: null,
    }),
  );
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Pickaway County GIS parcel_joined',
      original_url: 'https://www.arcgis.com/home/item.html?id=e24a6d5bde824acc9690f3783bde4b81',
    }),
  );
  trace('PPLandValue', 'tax', 'property_land_amount');
  trace('PPImprValue', 'tax', 'property_building_amount');
  await entity('tax', {
    tax_year: null,
    property_land_amount: a.PPLandValue,
    property_building_amount: a.PPImprValue,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  });
  await link('property_has_tax', 'property', 'tax');
  await link('tax_has_file', 'tax', 'file');
}
