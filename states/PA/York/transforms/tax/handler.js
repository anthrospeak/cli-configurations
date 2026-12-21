// York County Assessment and YCPC open data. Illustration and demonstration only.
const validPin = (id) => typeof id === 'string' && /^[0-9]{2}[A-Z0-9]{11}$/.test(id);
const capture = 'parcels';
const url = 'https://arcweb1.ycpc.org/server/rest/services/OPEN_DATA/Parcels/FeatureServer/0/query';
const fields = [
  'PIDN', 'DISTRICT', 'BLOCK', 'MAP', 'PARCEL', 'PARCEL_MAJOR', 'PARCEL_MINOR',
  'SITE_ST_NO', 'SITE_ST_DIR', 'SITE_ST_NAME', 'SITE_ST_SUF', 'PROPADR',
  'CLASS', 'LUC', 'ACRES', 'STYLE', 'NUM_STORIE', 'YRBLT', 'RES_LIVING_AREA',
  'COMM_YEAR_BUILT', 'HEATSYS', 'FUEL', 'CLEAN_GREEN', 'APRLAND', 'APRBLDG',
  'APRTOTAL', 'SALEDT', 'DEED_BK', 'DEED_PG',
];
const query = (id) => ({
  where: ["PIDN='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error && !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.features) && data.features.length === 1 &&
    a?.PIDN === id && a.DISTRICT === id.slice(0, 2) && a.BLOCK === id.slice(2, 5) &&
    a.MAP === id.slice(5, 7) && a.PARCEL === id.slice(7) &&
    a.PARCEL_MAJOR === id.slice(7, 11) && a.PARCEL_MINOR === id.slice(11) &&
    Object.keys(a).length === fields.length && fields.every((k) => Object.hasOwn(a, k))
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
const text = (v) => typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, ' ') : '';
function situs(a) {
  const no = a.SITE_ST_NO;
  const dir = text(a.SITE_ST_DIR);
  const street = text(a.SITE_ST_NAME);
  const end = text(a.SITE_ST_SUF);
  const type = suffix(end);
  const line = text(a.PROPADR);
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  const base = unit ? line.slice(0, unit.index) : line;
  if (!Number.isSafeInteger(no) || no <= 0 || no >= 99999 ||
      (a.SITE_ST_DIR != null && typeof a.SITE_ST_DIR !== 'string') ||
      (dir && !direction.test(dir)) || !type ||
      !/^(?:[A-Z][A-Z '-]*|\d+(?:ST|ND|RD|TH))$/.test(street) ||
      /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|TBD|VACANT|BOX|APT|SUITE|STE|UNIT|BLDG|AND|OR|VARIOUS|MULTIPLE|NO NAME|NO STREET|NOT ASSIGNED|NA)\b/.test(street) ||
      (unit && /^(?:0+|NONE|TBD|UNK|UNKNOWN|NULL|NA)$/.test(unit[1])) ||
      base !== [no, dir, street, end].filter(Boolean).join(' ')) return null;
  return {
    street_number: String(no),
    street_name: street,
    street_suffix_type: type,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    county_name: 'York',
    state_code: 'PA',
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
  if (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
    return ctx.reject('CONFLICTING_REQUEST_ID');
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
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('SOURCE_TEMPORARY');
  if (!validResponse(data, id)) return ctx.reject('INVALID_PARCEL_RESPONSE');
  return transform(ctx, request, id, data);
}
const requestPin = (q) => /^PIDN='([^']+)'$/.exec(q?.where?.[0])?.[1];
async function transform(ctx, request, id, data) {
  const { attributes: a, geometry } = data.features[0];
  const { x, y } = data.features[0].centroid ?? {};
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -77.15 || x > -76.22 || y < 39.71 || y > 40.23)
    return ctx.reject('INVALID_CENTROID');
  const site = situs(a);
  if (!site) return ctx.reject('INVALID_SITUS');
  const years = [a.YRBLT, a.COMM_YEAR_BUILT].filter((v) => v != null && v !== 0);
  if (years.some((v) => !Number.isInteger(v) || v < 1600 || v > new Date().getUTCFullYear()))
    return ctx.reject('INVALID_BUILD_YEAR');
  // Mixed sites may have multiple structures with different years.
  const year = new Set(years).size === 1 ? years[0] : null;
  const living = a.RES_LIVING_AREA;
  if (living != null && living !== 0 && (!Number.isSafeInteger(living) || living < 10))
    return ctx.reject('INVALID_LIVING_AREA');
  // The publisher identifies the APR components as assessment data.
  // Do not infer a tax year from the weekly refresh or a sale date.
  const values = [a.APRLAND, a.APRBLDG, a.APRTOTAL];
  if (values.every((v) => v === null)) return ctx.skip('NO_VALUATION');
  if (!values.every((v) => Number.isSafeInteger(v) && v >= 0) ||
      a.APRLAND + a.APRBLDG !== a.APRTOTAL) return ctx.reject('INCONSISTENT_VALUATION');
  if (!a.APRTOTAL) return ctx.skip('ZERO_VALUATION');
  if (a.CLEAN_GREEN != null && a.CLEAN_GREEN !== '') return ctx.skip('PREFERENTIAL_ASSESSMENT');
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
  trace('PIDN', 'property', 'parcel_identifier');
  trace('SITE_ST_NO', 'normalized_address', 'street_number');
  trace('SITE_ST_NAME', 'normalized_address', 'street_name');
  trace('SITE_ST_SUF', 'normalized_address', 'street_suffix_type');
  if (site.street_pre_directional_text) trace('SITE_ST_DIR', 'normalized_address', 'street_pre_directional_text');
  if (site.unit_identifier) trace('PROPADR', 'normalized_address', 'unit_identifier');
  await ctx.writeJson(source, request);
  await link('source_http_request_has_source_document', source, ctx.input.capture_documents[capture]);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  trace('PIDN', 'property', 'property_type');
  if (year) {
    property.property_structure_built_year = year;
    for (const key of ['YRBLT', 'COMM_YEAR_BUILT'])
      if (a[key] === year) trace(key, 'property', 'property_structure_built_year');
  }
  if (living) {
    property.livable_floor_area = String(living);
    trace('RES_LIVING_AREA', 'property', 'livable_floor_area');
  }
  const usage = { R: 'Residential', A: 'Residential', C: 'Commercial', I: 'Industrial', F: 'Agricultural' };
  if (Object.hasOwn(usage, a.CLASS)) {
    property.property_usage_type = usage[a.CLASS];
    trace('CLASS', 'property', 'property_usage_type');
  }
  if (a.CLASS === 'R' && (a.STYLE === 'RW' || a.LUC === '108')) {
    property.structure_form = 'TownhouseRowhouse';
    trace(a.STYLE === 'RW' ? 'STYLE' : 'LUC', 'property', 'structure_form');
  }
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
      name: 'York County Assessment and YCPC Parcels',
      original_url: 'https://www.arcgis.com/home/item.html?id=803b4da39e7b457ab6e7a5eeb3410abb',
    }),
  );
  trace('APRLAND', 'tax', 'property_land_amount');
  trace('APRBLDG', 'tax', 'property_building_amount');
  trace('APRTOTAL', 'tax', 'property_assessed_value_amount');
  await entity('tax', {
    tax_year: null,
    property_land_amount: a.APRLAND,
    property_building_amount: a.APRBLDG,
    property_assessed_value_amount: a.APRTOTAL,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  });
  await link('property_has_tax', 'property', 'tax');
  await link('tax_has_file', 'tax', 'file');
}
