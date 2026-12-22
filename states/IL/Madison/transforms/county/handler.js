const validPin = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d-\d{2}-\d{2}-\d{2}-\d{3}-\d{3}(?:\.\d{3})?$/.test(id);
// GIS Open Data © 2026 Madison County, Illinois GIS Department, CC BY 4.0.
// https://www.arcgis.com/home/item.html?id=1bd63878b0194f85862cf55d69759db6
// https://creativecommons.org/licenses/by/4.0/ — projected boundary and selected site fields.
const capture = 'parcels';
const url =
  'https://services.arcgis.com/Z0kKj2K728ngqqrp/arcgis/rest/services/County_Parcels/FeatureServer/12/query';
const fields = 'PIN,NUM,NUM_SUFF,ST_PRE,ST_NAME,ST_TYPE,ST_POST,CITY,STATE,ZIP,SQFT,ACRES';
const query = (id) => ({
  where: ["PIN='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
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
    data.features[0]?.attributes?.PIN === id &&
    Object.keys(data.features[0].attributes).sort().join() === fields.split(',').sort().join()
  );
}
const clean = (v) => (typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, ' ') : '');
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
function address(number, pre, street, type, post, unit, city, zip) {
  const invalid =
    /\b(?:UNKNOWN|UNK|NONE|NULL|VACANT|UNASSIGNED|NO ADDRESS|UNNAMED|TBD|NOT AVAILABLE|WITHHELD|REDACTED|MISSING|PO BOX|P O BOX|UNAVAILABLE|NA)\b/;
  const code = /^(62\d{3})(?:-?(\d{4}))?$/.exec(zip);
  if (
    !code ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    invalid.test(city) ||
    invalid.test(street) ||
    !/^0*[1-9]\d*[A-Z]?(?: 1\/2)?$/.test(number) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    (type && !suffix(type)) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|REAR|FLOOR|AND|OR)\b/.test(street)
  )
    return null;
  const route = /^(?:(?:STATE|IL|US|COUNTY) )?(?:ROUTE|RTE|HWY|HIGHWAY|ROAD) (\d+[A-Z]?)$/.exec(
    street,
  );
  if (!route && /\b\d+\b/.test(street)) return null;
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix(type) ?? null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: route?.[1] ?? null,
    city_name: city,
    county_name: 'Madison',
    state_code: 'IL',
    country_code: 'US',
    postal_code: code[1],
    plus_four_postal_code: code[2] && code[2] !== '0000' ? code[2] : null,
  };
}
async function publish(ctx, request, id, site) {
  const source = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to });
  async function entity(type, data, index = '') {
    const name = type + index;
    await ctx.writeJson(name, data);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  await ctx.writeJson(source, request);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents[capture],
  );
  await entity('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  });
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      section: null,
      range: null,
      township: null,
      block: null,
      lot: null,
    }),
  );
  return { entity, link };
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
const requestPin = (q) => /^PIN='([^']+)'$/.exec(q?.where?.[0])?.[1];
function situs(a) {
  if (
    a.STATE !== 'IL' ||
    fields
      .split(',')
      .some((k) => k !== 'SQFT' && k !== 'ACRES' && a[k] !== null && typeof a[k] !== 'string')
  )
    return null;
  const extra = clean(a.NUM_SUFF);
  if (extra && !/^(?:[A-Z]|1\/2)$/.test(extra)) return null;
  const number = clean(a.NUM) + (extra === '1/2' ? ' ' : '') + extra;
  const words = clean(a.ST_NAME).split(' ');
  let type = clean(a.ST_TYPE);
  // Some parcels carry the type in the street name with ST_TYPE empty.
  if (!type && words.length > 1 && suffix(words.at(-1))) type = words.pop();
  return address(
    number,
    clean(a.ST_PRE),
    words.join(' '),
    type,
    clean(a.ST_POST),
    '',
    clean(a.CITY),
    clean(a.ZIP),
  );
}
async function transform(ctx, request, id, data) {
  const { attributes: a, geometry } = data.features[0];
  const site = situs(a);
  if (!site) return ctx.reject('INVALID_SITUS');
  const sqft = a.SQFT,
    acres = a.ACRES;
  if (
    (sqft !== null && (!Number.isFinite(sqft) || sqft < 0)) ||
    (acres !== null && (!Number.isFinite(acres) || acres < 0)) ||
    (sqft > 0 && acres > 0 && Math.abs(sqft / 43560 - acres) > 0.0051)
  )
    return ctx.reject('INVALID_LOT_AREA');
  const rings = geometry?.rings;
  if (!Array.isArray(rings) || !rings.length) return ctx.reject('MISSING_BOUNDARY');
  let hasHole = false;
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
          p[0] < -91 ||
          p[0] > -89 ||
          p[1] < 38 ||
          p[1] > 40,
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
    if (area > 0) hasHole = true;
  }
  if (hasHole && rings.length === 1) return ctx.reject('INVALID_BOUNDARY');
  const trace = (key, entity, field) =>
    ctx.map(capture, ['features', 0, 'attributes', key], { entity, field });
  trace('PIN', 'property', 'parcel_identifier');
  trace('PIN', 'parcel', 'parcel_identifier');
  for (const [key, field] of Object.entries({
    NUM: 'street_number',
    NUM_SUFF: 'street_number',
    ST_PRE: 'street_pre_directional_text',
    ST_NAME: 'street_name',
    ST_TYPE: 'street_suffix_type',
    ST_POST: 'street_post_directional_text',
    CITY: 'city_name',
    STATE: 'state_code',
    ZIP: 'postal_code',
  }))
    if (a[key]) trace(key, 'normalized_address', field);
  if (site.street_suffix_type && !a.ST_TYPE)
    trace('ST_NAME', 'normalized_address', 'street_suffix_type');
  if (site.route_number) trace('ST_NAME', 'normalized_address', 'route_number');
  if (site.plus_four_postal_code) trace('ZIP', 'normalized_address', 'plus_four_postal_code');
  const { entity, link } = await publish(ctx, request, id, site);
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'GIS Open Data © 2026 Madison County, Illinois GIS Department. Selected fields, normalized site and WGS84 projection. CC BY 4.0 https://creativecommons.org/licenses/by/4.0/',
      original_url: 'https://www.arcgis.com/home/item.html?id=1bd63878b0194f85862cf55d69759db6',
    }),
  );
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }));
  // One geometry per disjoint exterior. Keep polygons with holes in the
  // original evidence only, as the schema cannot encode a cutout.
  if (!hasHole)
    for (const [i, ring] of rings.entries()) {
      ctx.map(capture, ['features', 0, 'geometry', 'rings', i], {
        entity: 'geometry_' + i,
        field: 'polygon',
      });
      const polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }));
      await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }, '_' + i));
    }
  if (sqft >= 1 || acres > 0) {
    if (sqft >= 1) for (const field of ['lot_area_sqft', 'lot_type']) trace('SQFT', 'lot', field);
    if (acres > 0) trace('ACRES', 'lot', 'lot_size_acre');
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_area_sqft: sqft >= 1 ? Math.round(sqft) : null,
        lot_size_acre: acres > 0 ? acres : null,
        lot_type:
          sqft >= 1
            ? sqft > 10890
              ? 'GreaterThanOneQuarterAcre'
              : 'LessThanOrEqualToOneQuarterAcre'
            : null,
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
}
