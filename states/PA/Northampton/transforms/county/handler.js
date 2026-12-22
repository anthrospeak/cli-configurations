// City of Bethlehem's Northampton County GIS layer joins assessment by CAMA_ID.
// PARCEL_ID is the seed key. Its interior spaces are significant.
const validPin = (id) =>
  typeof id === 'string' && id === id.trim() && /^[A-Z0-9][A-Z0-9 .-]{0,17}$/.test(id);
const capture = 'parcels';
const url =
  'https://services2.arcgis.com/NlbUAihbvA50xxJw/arcgis/rest/services/Northampton_Parcels/FeatureServer/0/query';
const fields =
  'PARCEL_ID,CAMA_ID,LOCATION,ASMT_ACREA,YEAR_BUILT,RES_YEAR_B,COM_YEAR_B,LAND_ASSES,BUILDING_A,TOTAL_ASSE,SALE_DATE,DEED';
const query = (id) => ({
  where: ["PARCEL_ID='" + id + "'"],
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
    a?.PARCEL_ID === id &&
    typeof a.CAMA_ID === 'string' &&
    a.CAMA_ID.slice(0, 18) === id.padEnd(18) &&
    /^\d{4}$/.test(a.CAMA_ID.slice(18)) &&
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
  if (typeof a.LOCATION !== 'string') return null;
  const match = /^(0*[1-9]\d{0,5}[A-Z]?) (.+)$/.exec(
    a.LOCATION.trim().toUpperCase().replace(/\s+/g, ' '),
  );
  if (!match || /^9{5,}/.test(match[1])) return null;
  const [, number, line] = match;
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
    county_name: 'Northampton',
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
const requestPin = (q) => /^PARCEL_ID='([^']+)'$/.exec(q?.where?.[0])?.[1];
async function transform(ctx, request, id, data) {
  const { attributes: a, geometry } = data.features[0];
  const { x, y } = data.features[0].centroid ?? {};
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -75.62 || x > -75.04 || y < 40.53 || y > 40.98)
    return ctx.reject('INVALID_CENTROID');
  const site = situs(a);
  if (!site) return ctx.reject('INVALID_SITUS');
  // The hosted export uses zero for empty year fields. Do not choose between
  // competing construction years for a parcel with multiple structures.
  const years = ['YEAR_BUILT', 'RES_YEAR_B', 'COM_YEAR_B'].filter(
    (field) => a[field] !== null && a[field] !== 0,
  );
  if (years.some((field) => !Number.isInteger(a[field]) || a[field] < 1600 ||
      a[field] > new Date().getUTCFullYear()))
    return ctx.reject('INVALID_BUILD_YEAR');
  const year = years.length && years.every((field) => a[field] === a[years[0]]) ? a[years[0]] : null;
  const acres = a.ASMT_ACREA;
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
          p[0] < -75.62 ||
          p[0] > -75.04 ||
          p[1] < 40.53 ||
          p[1] > 40.98,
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
  // One last-sale calendar date, stored at UTC midnight.
  const ms = a.SALE_DATE;
  if (ms !== null && (!Number.isSafeInteger(ms) || ms === 0 || ms % 86400000 !== 0 ||
      ms < Date.UTC(1800, 0, 1) || ms > Date.now() ||
      ['1899-12-30', '1900-01-01'].includes(new Date(ms).toISOString().slice(0, 10))))
    return ctx.reject('INVALID_TRANSFER_DATE');
  if (a.DEED != null && typeof a.DEED !== 'string') return ctx.reject('INVALID_DEED_REFERENCE');
  // Only split the documented year-series book and nonzero page format.
  const deed = /^(\d{4}-1) +(0*[1-9]\d*)$/.exec(a.DEED?.trim() ?? '');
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
  trace('PARCEL_ID', 'property', 'parcel_identifier');
  for (const field of ['street_number', 'street_name', 'street_suffix_type', 'unit_identifier',
    'street_pre_directional_text', 'street_post_directional_text'])
    if (site[field]) trace('LOCATION', 'normalized_address', field);
  await ctx.writeJson(source, request);
  await link('source_http_request_has_source_document', source, ctx.input.capture_documents[capture]);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  trace('PARCEL_ID', 'property', 'property_type');
  if (year) {
    property.property_structure_built_year = year;
    for (const key of years) trace(key, 'property', 'property_structure_built_year');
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
      name: 'Northampton County GIS Division via City of Bethlehem',
      original_url: 'https://www.arcgis.com/home/item.html?id=07e077a23f08465f891e7611575445b6',
    }),
  );
  trace('PARCEL_ID', 'parcel', 'parcel_identifier');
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
    trace('ASMT_ACREA', 'lot', 'lot_size_acre');
    trace('ASMT_ACREA', 'lot', 'lot_type');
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
  trace('SALE_DATE', 'sales_history', 'ownership_transfer_date');
  await entity('sales_history', { ownership_transfer_date: new Date(ms).toISOString().slice(0, 10) });
  await link('property_has_sales_history', 'property', 'sales_history');
  if (deed) {
    trace('DEED', 'deed', 'book');
    trace('DEED', 'deed', 'page');
    await entity('deed', { book: deed[1], page: deed[2] });
    await link('sales_history_has_deed', 'sales_history', 'deed');
    await link('deed_has_file', 'deed', 'file');
  }
}
