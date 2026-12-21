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
  const { attributes: a, geometry } = data.features[0];
  const { x, y } = data.features[0].centroid ?? {};
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -84 || x > -82 || y < 39 || y > 40)
    return ctx.reject('INVALID_CENTROID');
  const site = situs(a.PPAddress);
  if (!site) return ctx.reject('INVALID_SITUS');
  const acres = a.PPAcres;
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
          p[0] < -84 ||
          p[0] > -82 ||
          p[1] < 39 ||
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
    if (area > 0) holes++;
  }
  if (holes === rings.length) return ctx.reject('INVALID_BOUNDARY');
  const year = a.PPYearBuilt;
  const area = a.PPLivingArea;
  if (year != null && year !== '' && year !== '0' &&
      (typeof year !== 'string' || !/^[12]\d{3}$/.test(year) || Number(year) > new Date().getUTCFullYear()))
    return ctx.reject('INVALID_BUILD_YEAR');
  if (area != null && area !== '' &&
      (typeof area !== 'string' || !/^\d+$/.test(area) || !Number.isSafeInteger(Number(area))))
    return ctx.reject('INVALID_LIVING_AREA');
  // Ohio Administrative Code 5703-25-10. Only use corroborated broad classes.
  const classes = { R: [5, 'Residential'], A: [1, 'Agricultural'], C: [4, 'Commercial'], I: [3, 'Industrial'] };
  const code = a.PPClassCode;
  const use = typeof code === 'string' && /^[RACI]$/.test(code) ? classes[code] : null;
  if (a.PPClassNumber !== null && (!Number.isInteger(a.PPClassNumber) ||
      (use && Math.floor(a.PPClassNumber / 100) !== use[0])))
    return ctx.reject('INVALID_LAND_CLASS');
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
  if (Number(year) > 0) {
    property.property_structure_built_year = Number(year);
    trace('PPYearBuilt', 'property', 'property_structure_built_year');
  }
  if (use && a.PPClassNumber !== null) {
    property.property_usage_type = use[1];
    trace('PPClassCode', 'property', 'property_usage_type');
    trace('PPClassNumber', 'property', 'property_usage_type');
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
      name: 'Pickaway County GIS parcel_joined',
      original_url: 'https://www.arcgis.com/home/item.html?id=e24a6d5bde824acc9690f3783bde4b81',
    }),
  );
  if (Number(area) > 0) {
    // Only the reported living area is represented as finished interior space.
    for (const field of ['livable_area_sq_ft', 'is_finished', 'is_exterior'])
      trace('PPLivingArea', 'layout', field);
    await link(
      'property_has_layout',
      'property',
      await entity('layout', {
        space_type: 'Building',
        space_type_index: '1',
        livable_area_sq_ft: Number(area),
        flooring_material_type: null,
        size_square_feet: null,
        has_windows: null,
        window_design_type: null,
        window_material_type: null,
        window_treatment_type: null,
        is_finished: true,
        furnished: null,
        paint_condition: null,
        flooring_wear: null,
        clutter_level: null,
        visible_damage: null,
        countertop_material: null,
        cabinet_style: null,
        fixture_finish_quality: null,
        design_style: null,
        natural_light_quality: null,
        decor_elements: null,
        pool_type: null,
        pool_equipment: null,
        spa_type: null,
        safety_features: null,
        view_type: null,
        lighting_features: null,
        condition_issues: null,
        is_exterior: false,
        pool_condition: null,
        pool_surface_type: null,
        pool_water_quality: null,
      }),
    );
  }
  trace('Parcel', 'parcel', 'parcel_identifier');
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
    trace('PPAcres', 'lot', 'lot_size_acre');
    trace('PPAcres', 'lot', 'lot_type');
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
}
