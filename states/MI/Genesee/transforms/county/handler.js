function boundaries(data) {
  const rings = data.features[0].geometry?.rings;
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length
  )
    return null;
  const polygons = [];
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -83.9 ||
          p[0] > -83.5 ||
          p[1] < 42.9 ||
          p[1] > 43.15,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null;
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
    if (area <= 0) return null;
    polygons.push(
      ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    );
  }
  return polygons;
}

// City of Flint only. PIDdash is the literal municipal key, without a county prefix.
const url =
  'https://services5.arcgis.com/lqqWNtSxx8Akj04A/arcgis/rest/services/Main_COF_Parcel_view/FeatureServer/0/query';
const fields =
  'PIDdash,PIDText,Prop_Add,Prop_Num,Prop_Dir,Prop_Stree,Prop_Unit,Prop_City,Prop_State,Prop_Zip,Use_Type,Year_Built,LegalDesc,Zoning,LandNetAcr,HomeSEV,Land_Value,Resb_Value'.split(
    ',',
  );
const validId = (id) =>
  typeof id === 'string' &&
  /^\d{2}-\d{2}-\d{3}-\d{3}$/.test(id) &&
  /[1-9]/.test(id);
function request(id) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["PIDdash='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.PIDdash === id &&
    a.PIDText === id.replaceAll('-', '') &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid = Symbol('invalid');
function address(number, dir, street, unit, city, state, zip) {
  if (
    [dir, street, unit, city, state].some(
      (s) => s != null && (typeof s !== 'string' || /[\r\n]/.test(s)),
    )
  )
    throw invalid;
  const pre = clean(dir),
    name = clean(street),
    place = clean(city),
    apt = clean(unit),
    postal = zip === 0 ? '' : clean(zip);
  const type = / (\w+)$/.exec(name)?.[1];
  const suffix =
    {
      STREET: 'St',
      AVENUE: 'Ave',
      ROAD: 'Rd',
      COURT: 'Ct',
      DRIVE: 'Dr',
      LANE: 'Ln',
      BOULEVARD: 'Blvd',
      CIRCLE: 'Cir',
      HIGHWAY: 'Hwy',
      PARKWAY: 'Pkwy',
      TRAIL: 'Trl',
      PLACE: 'Pl',
    }[type] ??
    'St Ave Rd Ln Ct Dr Blvd Hwy Cir Pkwy Way Ter Pl Trl Sq Park Run'
      .split(' ')
      .find((t) => t.toUpperCase() === type);
  const base = suffix ? name.slice(0, -type.length - 1) : name;
  if (
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    number > 99999 ||
    number === 99999 ||
    (pre && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(pre)) ||
    !suffix ||
    !/[A-Z]/.test(base) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(base) ||
    /^\d+ /.test(base) ||
    /\b(?:P *O BOX|BLK|BLOCK|LOT|APT|STE|UNIT|SUITE|BLDG|N|E|S|W|NW|NE|SW|SE)\b/.test(
      base.replaceAll('.', ''),
    ) ||
    [base, place, apt].some((v) =>
      /\b(?:NONE|UNASSIGNED|UNKNOWN|VACANT|MISSING|UNAVAILABLE|ADDRESS|TBD|MULTIPLE|NULL|TEST|UNNAMED|N A|NA|UNK|VARIOUS|REDACTED)\b/.test(
        v,
      ),
    ) ||
    (apt && (!/^[A-Z0-9][A-Z0-9-]*$/.test(apt) || /^0+$/.test(apt))) ||
    (place && !/^[A-Z][A-Z '-]+$/.test(place)) ||
    clean(state) !== 'MI' ||
    (postal && !/^48[45]\d{2}$/.test(postal))
  )
    throw invalid;
  return {
    street_number: String(number),
    street_name: base,
    street_suffix_type: suffix,
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    unit_identifier: apt || null,
    city_name: place || null,
    postal_code: postal || null,
    state_code: 'MI',
    country_code: 'US',
    county_name: 'Genesee',
    route_number: null,
    plus_four_postal_code: null,
  };
}
function sameRequest(actual, expected) {
  const q = actual?.multiValueQueryString,
    want = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.body == null &&
    actual.headers == null &&
    actual.json == null &&
    q &&
    Object.keys(q).length === Object.keys(want).length &&
    Object.keys(want).every(
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === want[k][0],
    )
  );
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(
        ([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27'),
      )
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const [capture] = archive.captures;
  if (archive.captures.length !== 1 || capture?.name !== source)
    return ctx.reject('INVALID_CAPTURE_SET');
  const doc = ctx.input.capture_documents?.[source];
  if (!doc) return ctx.block('EMBED_CAPTURES_REQUIRED');
  let data;
  try {
    data = parse(ctx.readCaptureBytes(source).toString());
  } catch {
    return ctx.reject('INVALID_CAPTURE_JSON');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('TEMPORARY_SERVICE_ERROR');
  let record;
  try {
    record = verify(ctx, archive.request_identifier, capture.request, data);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    throw e;
  }
  if (record.skip) return ctx.skip(record.skip);
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to });
  const trace = (k, entity, field) =>
    ctx.map(source, ['features', 0, 'attributes', k], { entity, field });
  const requestName = 'source_http_request';
  async function entity(type, obj, name = type) {
    await ctx.writeJson(name, obj);
    await link(type + '_has_source_http_request', name, requestName);
    return name;
  }
  await ctx.writeJson(requestName, capture.request);
  await link('source_http_request_has_source_document', requestName, doc);
  await write(ctx, record, entity, link, trace);
}
const source = 'parcel',
  parse = JSON.parse;
function verify(ctx, requestId, req, data) {
  const id = /^PIDdash='([^']+)'$/.exec(
    req?.multiValueQueryString?.where?.[0],
  )?.[1];
  if (
    !validId(id) ||
    (requestId != null && requestId !== id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id) ||
    !sameRequest(req, request(id)) ||
    !exact(data, id)
  )
    throw invalid;
  const { attributes: a, centroid: c } = data.features[0];
  if (
    [
      'Prop_Add',
      'Prop_City',
      'Prop_Stree',
      'Use_Type',
      'LegalDesc',
      'Zoning',
    ].some((k) => a[k] != null && typeof a[k] !== 'string')
  )
    throw invalid;
  if (!a.Prop_Num && !/^[1-9]/.test(clean(a.Prop_Add)))
    return { skip: 'NO_NUMBERED_SITE' };
  const site = address(
    a.Prop_Num,
    a.Prop_Dir,
    a.Prop_Stree,
    a.Prop_Unit,
    a.Prop_City,
    a.Prop_State,
    a.Prop_Zip,
  );
  if (
    (site.city_name && site.city_name !== 'FLINT') ||
    (site.postal_code && !site.postal_code.startsWith('485')) ||
    clean(a.Prop_Add) !==
      [a.Prop_Num, clean(a.Prop_Dir), clean(a.Prop_Stree)]
        .filter(Boolean)
        .join(' ')
  )
    throw invalid;
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(c?.x) ||
    !Number.isFinite(c.y) ||
    c.x < -83.9 ||
    c.x > -83.5 ||
    c.y < 42.9 ||
    c.y > 43.15
  )
    throw invalid;
  // The city's 254-character dBase field can end mid-description.
  const description = a.LegalDesc?.trim() || '';
  const legal = description.length < 254 ? description || null : null;
  const survey = /^UNPLATTED[. ].*?\bSEC (\d+), T(\d+N), R(\d+E) DESC AS /.exec(
    description,
  );
  const multiple = /^([A-Z][A-Z '.-]+) LOTS \d+ AND \d+\.?$/i.exec(legal ?? '');
  const plat = /^([A-Z][A-Z '.-]+) LOT ([0-9]+[A-Z]?)\.?$/i.exec(legal ?? '');
  const location = {
    latitude: c.y,
    longitude: c.x,
    lot: plat?.[2] ?? null,
    block: null,
    section: survey?.[1] ?? null,
    township: survey?.[2] ?? null,
    range: survey?.[3] ?? null,
  };
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  if (plat || multiple) property.subdivision = (plat ?? multiple)[1];
  if (
    ['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(
      a.Use_Type,
    )
  )
    property.property_usage_type = a.Use_Type;
  if (a.Zoning?.trim()) property.zoning = a.Zoning.trim();
  if (a.Year_Built != null && a.Year_Built !== 0) {
    if (
      !Number.isInteger(a.Year_Built) ||
      a.Year_Built < 1700 ||
      a.Year_Built > 2026
    )
      throw invalid;
    property.property_structure_built_year = a.Year_Built;
  }
  const file = { name: 'City of Flint parcel ' + id, original_url: href(req) };
  const polygons = boundaries(data);
  if (!polygons) throw invalid;
  const acres = a.LandNetAcr;
  if (acres != null && (!Number.isFinite(acres) || acres < 0)) throw invalid;
  const sqft = acres * 43560;
  const lot = acres
    ? {
        lot_size_acre: acres,
        lot_area_sqft: Math.round(sqft),
        lot_type:
          sqft > 10890
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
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
      }
    : null;
  return { site, property, location, file, lot, polygons };
}
async function write(
  ctx,
  { site, property, file, location, lot, polygons, tax },
  entity,
  link,
  trace,
) {
  for (const [field, k] of Object.entries({
    street_number: 'Prop_Num',
    street_pre_directional_text: 'Prop_Dir',
    street_name: 'Prop_Stree',
    street_suffix_type: 'Prop_Stree',
    unit_identifier: 'Prop_Unit',
    city_name: 'Prop_City',
    state_code: 'Prop_State',
    postal_code: 'Prop_Zip',
  }))
    if (site[field]) trace(k, 'normalized_address', field);
  for (const [field, k] of Object.entries({
    parcel_identifier: 'PIDdash',
    property_type: 'PIDdash',
    property_legal_description_text: 'LegalDesc',
    subdivision: 'LegalDesc',
    zoning: 'Zoning',
    property_usage_type: 'Use_Type',
    property_structure_built_year: 'Year_Built',
  }))
    if (property[field]) trace(k, 'property', field);
  for (const field of ['lot', 'section', 'township', 'range'])
    if (location[field]) trace('LegalDesc', 'location', field);
  for (const [k, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map(source, ['features', 0, 'centroid', k], {
      entity: 'location',
      field,
    });
  await entity('property', property);
  for (const [rel, type, v] of [
    ['address', 'normalized_address', site],
    ['location', 'location', location],
    ['file', 'file', file],
  ])
    await link('property_has_' + rel, 'property', await entity(type, v));
  trace('PIDdash', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: property.parcel_identifier }),
  );
  for (const [i, polygon] of polygons.entries()) {
    const name = 'geometry_' + i;
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    });
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', { polygon }, name),
    );
  }

  if (lot) {
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      trace('LandNetAcr', 'lot', field);
    await link('property_has_lot', 'property', await entity('lot', lot));
  }
}
