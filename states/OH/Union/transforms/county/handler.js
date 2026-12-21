// City of Marysville — Union County Parcels. CAMANO is the fixed-width, compact form of the county APN.
const validPin = (id) => typeof id === 'string' && /^\d{2}-\d{7}\.\d{4}$/.test(id);
const compact = (id) => id.replace(/[-.]/g, '');
const capture = 'parcels';
const url =
  'https://services3.arcgis.com/ccRMrVzOSHBUG6X2/arcgis/rest/services/Union%20County%20Parcels/FeatureServer/0/query';
const fields =
  'CAMANO,Parcel,PropertyLo,PropertyAd,Property_1,Property_2,Property_3,Property_4,Property_5,Property_6,Property_7,Property_8,Property_9,Propert_10,Propert_11,PropertyBu,ClassCode,ClassNumbe,Legal1,Legal2,Legal3,Total_Acre,AppraisedM,AppraisedT,AppraisedI,AssessedMa,AssessedTa,AssessedIm';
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
    data.features[0].attributes.Parcel === compact(id) &&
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
  // Shapefile names are abbreviated. Require the complete street line to
  // agree with its component fields. Unresolved extra site parts are unsafe.
  if (
    [a.PropertyAd, a.Property_1, a.Property_2, a.Property_4, a.Property_5, a.PropertyBu].some(
      (v) => v != null && v !== '',
    )
  )
    return null;
  const number = a.Property_6,
    line = clean(a.PropertyLo);
  const road = [clean(a.Property_8), clean(a.Property_9)].filter(Boolean).join(' ');
  const city = clean(a.Property_3),
    state = clean(a.Property_7),
    zip = clean(a.Propert_10),
    plus = clean(a.Propert_11);
  if ([a.Property_9, a.Propert_11].some((v) => v != null && typeof v !== 'string')) return null;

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
  const { attributes: a, geometry } = data.features[0];
  const { x, y } = data.features[0].centroid ?? {};
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -84 || x > -82 || y < 40 || y > 41)
    return ctx.reject('INVALID_CENTROID');
  const site = situs(a);
  if (!site) return ctx.reject('INVALID_SITUS');
  const acres = a.Total_Acre;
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
          p[1] < 40 ||
          p[1] > 41,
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

  const legal = [a.Legal1, a.Legal2, a.Legal3];
  if (legal.some((v) => v != null && typeof v !== 'string'))
    return ctx.reject('INVALID_LEGAL_DESCRIPTION');
  // Ohio Administrative Code 5703-25-10. Require both class fields to agree.
  const classes = {
    R: ['5', 'Residential'],
    A: ['1', 'Agricultural'],
    C: ['4', 'Commercial'],
    I: ['3', 'Industrial'],
  };
  const use =
    typeof a.ClassCode === 'string' && Object.hasOwn(classes, a.ClassCode)
      ? classes[a.ClassCode]
      : null;
  if (
    use &&
    (typeof a.ClassNumbe !== 'string' ||
      !/^\d{3}$/.test(a.ClassNumbe) ||
      a.ClassNumbe[0] !== use[0])
  )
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
  trace('CAMANO', 'property', 'parcel_identifier');
  const components = {
    street_number: 'Property_6',
    city_name: 'Property_3',
    state_code: 'Property_7',
    postal_code: 'Propert_10',
    plus_four_postal_code: 'Propert_11',
  };
  for (const [field, value] of Object.entries(site))
    if (value != null && !['county_name', 'country_code'].includes(field))
      trace(components[field] ?? 'PropertyLo', 'normalized_address', field);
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

  property.property_legal_description_text =
    legal
      .map((v) => v?.trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ') || null;
  for (const k of ['Legal1', 'Legal2', 'Legal3'])
    if (clean(a[k])) trace(k, 'property', 'property_legal_description_text');
  if (use) {
    property.property_usage_type = use[1];
    trace('ClassCode', 'property', 'property_usage_type');
    trace('ClassNumbe', 'property', 'property_usage_type');
    // State dwelling codes specify one, two or three families. Leave
    // county-specific extensions and other classifications unquantified.
    const units = { 510: 1, 520: 2, 530: 3 }[a.ClassNumbe];
    if (units) {
      property.number_of_units = units;
      trace('ClassNumbe', 'property', 'number_of_units');
    }
  }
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
      name: 'City of Marysville — Union County Parcels',
      original_url: 'https://www.arcgis.com/home/item.html?id=4d70d831f576427e911f0c4653ea57b9',
    }),
  );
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
    trace('Total_Acre', 'lot', 'lot_size_acre');
    trace('Total_Acre', 'lot', 'lot_type');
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
