// Beaver County GIS, Parcels_Tyler. The compact PIN is the county seed key.
const validPin = (id) => typeof id === 'string' && /^\d{9}[A-Z0-9]{3}$/.test(id);
const capture = 'parcels';
const url =
  'https://services7.arcgis.com/l2BIXyqwNP1AZou5/arcgis/rest/services/Parcels_Tyler/FeatureServer/0/query';
const fields = 'STF,COF,PIN,Parcel_ID,Location_Number,Location_Street,Year_Built,Landuse,Total_Acres,Assessment_Year,Ratio,Land_Value,Building_Value,Total_Value,Land_Mark_Value,Building_Mark_Value,Total_Mark_Value,Sale_Date,Book,Page';
const query = (id) => ({
  where: ["PIN='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.features) &&
    data.features.length === 1 &&
    a?.STF === '42' && a.COF === '007' &&
    a.PIN === id &&
    a.Parcel_ID === id.slice(0, 2) + '-' + id.slice(2, 5) + '-' + id.slice(5, 9) + '.' + id.slice(9) &&
    Object.keys(a).sort().join() === fields.split(',').sort().join()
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
  if (typeof a.Location_Number !== 'string' || typeof a.Location_Street !== 'string') return null;
  const number = a.Location_Number.trim().toUpperCase();
  if (!/^0*[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5,}/.test(number)) return null;
  const line = a.Location_Street.trim().toUpperCase().replace(/\s+/g, ' ');
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  if (unit && /^(?:0+|NONE|TBD|UNK|UNKNOWN|NULL|NA)$/.test(unit[1])) return null;
  const words = (unit ? line.slice(0, unit.index) : line).split(' ');
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const type = suffix(words.pop());
  const pre = direction.test(words[0]) ? words.shift() : null;
  const street = words.join(' ');
  if (
    !type || !/^(?:[A-Z][A-Z '-]*|\d+(?:ST|ND|RD|TH))$/.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|TBD|VACANT|BOX|APT|SUITE|STE|UNIT|BLDG|AND|OR|VARIOUS|MULTIPLE|UNAVAILABLE|NO NAME|NO STREET|NOT ASSIGNED|NA)\b/.test(street)
  ) return null;
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    county_name: 'Beaver',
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
const requestPin = (q) => /^PIN='([^']+)'$/.exec(q?.where?.[0])?.[1];
async function transform(ctx, request, id, data) {
  const { attributes: a, geometry } = data.features[0];
  const { x, y } = data.features[0].centroid ?? {};
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -80.53 || x > -80.14 || y < 40.47 || y > 40.86)
    return ctx.reject('INVALID_CENTROID');
  const site = situs(a);
  if (!site) return ctx.reject('INVALID_SITUS');
  const year = a.Year_Built;
  if (year != null && year !== 0 && (!Number.isInteger(year) || year < 1600 ||
      year > new Date().getUTCFullYear()))
    return ctx.reject('INVALID_BUILD_YEAR');
  const acres = a.Total_Acres;
  if (acres !== null && (!Number.isFinite(acres) || acres < 0))
    return ctx.reject('INVALID_LOT_AREA');
  const rings = geometry?.rings;
  if (!Array.isArray(rings) || !rings.length) return ctx.reject('MISSING_BOUNDARY');
  let holes = 0;
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !Number.isFinite(p[0]) ||
          !Number.isFinite(p[1]) ||
          p[0] < -80.53 ||
          p[0] > -80.14 ||
          p[1] < 40.47 ||
          p[1] > 40.86,
      ) ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
      new Set(ring.map((p) => p.join())).size < 3
    )
      return ctx.reject('INVALID_BOUNDARY');
    // ArcGIS exterior rings run clockwise. Translate before summing to limit cancellation.
    const [x, y] = ring[0];
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i - 1][0] - x) * (ring[i][1] - y) - (ring[i][0] - x) * (ring[i - 1][1] - y);
    if (!area) return ctx.reject('DEGENERATE_BOUNDARY');
    if (area > 0) holes++;
  }
  if (holes === rings.length) return ctx.reject('INVALID_BOUNDARY');
  // The layer stores the last sale as a UTC date (noon in the 2023 snapshot).
  const ms = a.Sale_Date;
  if (ms !== null && (ms === 0 || !Number.isSafeInteger(ms) ||
      ![0, 12].includes(new Date(ms).getUTCHours()) || ms % 3600000 !== 0 ||
      ms < Date.UTC(1800, 0, 1) || ms > Date.now() ||
      ['1899-12-30', '1900-01-01'].includes(new Date(ms).toISOString().slice(0, 10))))
    return ctx.reject('INVALID_TRANSFER_DATE');
  if ([a.Book, a.Page].some((v) => v != null && (!Number.isSafeInteger(v) || v < 0)))
    return ctx.reject('INVALID_DEED_REFERENCE');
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
  trace('PIN', 'property', 'parcel_identifier');
  trace('STF', 'normalized_address', 'state_code');
  trace('COF', 'normalized_address', 'county_name');
  trace('Location_Number', 'normalized_address', 'street_number');
  for (const field of ['street_name', 'street_suffix_type', 'unit_identifier',
    'street_pre_directional_text', 'street_post_directional_text'])
    if (site[field]) trace('Location_Street', 'normalized_address', field);
  await ctx.writeJson(source, request);
  await link('source_http_request_has_source_document', source, ctx.input.capture_documents[capture]);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  trace('PIN', 'property', 'property_type');
  if (year) {
    property.property_structure_built_year = year;
    trace('Year_Built', 'property', 'property_structure_built_year');
  }
  if (a.Landuse === 'SINGLE FAMILY DWELLING-DETACHED') {
    property.property_usage_type = 'Residential';
    property.structure_form = 'SingleFamilyDetached';
    trace('Landuse', 'property', 'property_usage_type');
    trace('Landuse', 'property', 'structure_form');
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
      name: 'Beaver County GIS Parcels_Tyler',
      original_url: 'https://www.arcgis.com/home/item.html?id=26e83ddfbcfd42d399ee117ac7583a10',
    }),
  );
  trace('PIN', 'parcel', 'parcel_identifier');
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }));
  // One geometry per disjoint exterior. Keep polygons with holes in the
  // original evidence only, as the schema cannot encode a cutout.
  if (!holes)
    for (const [i, ring] of rings.entries()) {
      ctx.map(capture, ['features', 0, 'geometry', 'rings', i], {
        entity: 'geometry_' + i,
        field: 'polygon',
      });
      const polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }));
      await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }, '_' + i));
    }
  if (acres > 0) {
    trace('Total_Acres', 'lot', 'lot_size_acre');
    trace('Total_Acres', 'lot', 'lot_type');
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_area_sqft: null,
        lot_size_acre: acres,
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_length_feet: null,
        lot_width_feet: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      }),
    );
  }
  if (ms === null) return;
  // The parcel layer does not establish parcel-level price allocation.
  trace('Sale_Date', 'sales_history', 'ownership_transfer_date');
  await entity('sales_history', { ownership_transfer_date: new Date(ms).toISOString().slice(0, 10) });
  await link('property_has_sales_history', 'property', 'sales_history');
  if (a.Book && a.Page) {
    trace('Book', 'deed', 'book');
    trace('Page', 'deed', 'page');
    await entity('deed', { book: String(a.Book), page: String(a.Page) });
    await link('sales_history_has_deed', 'sales_history', 'deed');
    await link('deed_has_file', 'deed', 'file');
  }
}
