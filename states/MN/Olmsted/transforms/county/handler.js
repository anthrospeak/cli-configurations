// MnGeo Open Parcels, Olmsted County. Request only identifiers, site,
// survey components, land use and estimated values.
const fields =
  'county_pin,state_pin,co_code,co_name,state_code,anumber,anumberpre,anumbersuf,st_name,st_pre_typ,st_pre_mod,st_pre_sep,st_pre_dir,st_pos_dir,st_pos_typ,st_pos_mod,sub_id1,sub_type1,sub_id2,sub_type2,postcomm,zip,zip4,lot,block,plat_name,section,township,range,range_dir,acres_deed,useclass1,useclass2,emv_land,emv_bldg,emv_total'.split(
    ',',
  );
const pin = (id) => typeof id === 'string' && /^(?!0{12})[0-9]{12}$/.test(id);
function request(id) {
  return {
    url: 'https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_mngeo/plan_parcels_open/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: [`co_code='27109' AND county_pin='${id}'`],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(d, id) {
  const a = d?.features?.[0]?.attributes;
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    a?.county_pin === id &&
    a.co_code === '27109' &&
    a.co_name === 'Olmsted' &&
    a.state_code === 'MN' &&
    a.state_pin === '27109-' + id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0]).replace(/%20/g, '+').replace(/'/g, '%27'),
      )
      .join('&')
  );
}
function matches(req, id) {
  const expected = request(id),
    q = req?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    req?.method === 'GET' &&
    req.url === expected.url &&
    req.headers == null &&
    req.body == null &&
    req.json == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    )
  );
}
const clean = (v) => v?.trim().replace(/\s+/g, ' ').toUpperCase() || '';
const placeholder =
  /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL|UNAVAILABLE|BOX|VACANT|VARIOUS|MULTIPLE|NO ADDRESS|LOT|UNDEFINED|UNKN|ADDRESS|N A|NA)\b/;
const validName = (s) =>
  /^[A-Z0-9][A-Z0-9 '.-]*$/.test(s) &&
  !placeholder.test(s) &&
  !/^0+$/.test(s) &&
  !/\b(?:N|S|W|E|NE|NW|SE|SW|UNIT|STE|APT|SUITE|BLDG|APARTMENT|AND)\b/.test(s);
const validCity = (s) => /^[A-Z][A-Z '.-]+$/.test(s) && !placeholder.test(s);
function writer(ctx, req, name) {
  const source = 'source_http_request_' + name;
  let n = 0;
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + ++n });
  const trace = (k, entity, field) =>
    ctx.map(name, ['features', 0, 'attributes', k], { entity, field });
  async function put(type, value, key = type) {
    await ctx.writeJson(key, value);
    await link(type + '_has_source_http_request', key, source);
    return key;
  }
  async function begin() {
    await ctx.writeJson(source, req);
    await link(
      'source_http_request_has_source_document',
      source,
      ctx.input.capture_documents[name],
    );
  }
  return { link, put, trace, begin };
}
function boundary(rings) {
  if (!Array.isArray(rings) || !rings.length) return null;
  const origin = rings[0]?.[0];
  let area = 0,
    x = 0,
    y = 0;
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -93 ||
          p[0] > -92 ||
          p[1] < 43.7 ||
          p[1] > 44.3,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null;
    let signed = 0;
    for (let i = 1; i < ring.length; i++) {
      const ax = ring[i - 1][0] - origin[0],
        ay = ring[i - 1][1] - origin[1],
        bx = ring[i][0] - origin[0],
        by = ring[i][1] - origin[1];
      const cross = ax * by - ay * bx;
      signed += cross;
      x += (ax + bx) * cross;
      y += (ay + by) * cross;
    }
    if (signed === 0) return null;
    if (signed > 0) return { hole: true };
    area += signed;
  }
  return {
    longitude: origin[0] + x / (3 * area),
    latitude: origin[1] + y / (3 * area),
  };
}
const directions = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
};
const suffixes = {
  AVENUE: 'Ave',
  STREET: 'St',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  DRIVE: 'Dr',
  ROAD: 'Rd',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  HIGHWAY: 'Hwy',
  TRAIL: 'Trl',
  PLACE: 'Pl',
  PARKWAY: 'Pkwy',
  WAY: 'Way',
  TERRACE: 'Ter',
  PATH: 'Path',
  COVE: 'Cv',
  RUN: 'Run',
  MANOR: 'Mnr',
  PASS: 'Pass',
  CROSSING: 'Xing',
  SQUARE: 'Sq',
  POINT: 'Pt',
  RIDGE: 'Rdg',
  LOOP: 'Loop',
  CURVE: 'Curv',
  GROVE: 'Grv',
  PARK: 'Park',
  PLAZA: 'Plz',
  WALK: 'Walk',
  BEND: 'Bnd',
  VIEW: 'Vw',
  HOLLOW: 'Holw',
  HEIGHTS: 'Hts',
  VALLEY: 'Vly',
  BEACH: 'Bch',
  LANDING: 'Lndg',
};
function code(v, dict) {
  const s = clean(v);
  if (!s) return null;
  return dict[s] ?? Object.values(dict).find((x) => x.toUpperCase() === s);
}
function address(a) {
  const city = clean(a.postcomm),
    type = clean(a.sub_type1),
    unit = clean(a.sub_id1),
    name = clean(a.st_name),
    prefix = clean(a.st_pre_typ);
  if (
    !validCity(city) ||
    !validName(name) ||
    !/^55\d{3}$/.test(a.zip) ||
    (a.zip4 && !/^\d{4}$/.test(a.zip4))
  )
    return null;
  if (
    [
      a.anumberpre,
      a.anumbersuf,
      a.st_pre_mod,
      a.st_pre_sep,
      a.st_pos_mod,
      a.sub_type2,
      a.sub_id2,
    ].some(clean)
  )
    return null;
  if (
    prefix &&
    (!/^(COUNTY ROAD|COUNTY HIGHWAY|STATE HIGHWAY|HIGHWAY|US HIGHWAY)$/.test(
      prefix,
    ) ||
      !/^\d+[A-Z]?$/.test(name))
  )
    return null;
  if (
    type &&
    (!unit || !['UNIT', 'APARTMENT', 'APT', 'SUITE', 'STE'].includes(type))
  )
    return null;
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^0+$/.test(unit) ||
      placeholder.test(unit))
  )
    return null;
  if (
    !unit &&
    (/\b(?:CONDO|CONDOMINIUM)\b/.test(clean(a.useclass2)) ||
      /^(UNIT|UNT)$/.test(clean(a.lot)))
  )
    return null;
  const pre = code(a.st_pre_dir, directions),
    post = code(a.st_pos_dir, directions),
    suffix = code(a.st_pos_typ, suffixes);
  if ([pre, post, suffix].includes(undefined)) return null;
  return {
    country_code: 'US',
    state_code: a.state_code,
    county_name: a.co_name,
    city_name: city,
    postal_code: a.zip,
    plus_four_postal_code: a.zip4 || null,
    street_number: String(a.anumber),
    street_name: prefix ? prefix + ' ' + name : name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit || null,
    route_number: null,
  };
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    c = archive?.captures;
  if (
    !Array.isArray(c) ||
    c.length !== 1 ||
    c[0]?.name !== 'parcel' ||
    !ctx.input.capture_documents?.parcel
  )
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const req = c[0].request,
    id =
      archive.request_identifier ??
      /county_pin='(\d+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
  if (
    !pin(id) ||
    !matches(req, id) ||
    archive.sourceUrl !== href(req) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH');
  let d;
  try {
    d = JSON.parse(await ctx.readCapture('parcel'));
  } catch {
    return ctx.reject('MALFORMED_CAPTURE');
  }
  if ([429, 502, 503, 504].includes(d?.error?.code))
    return ctx.retry('SERVICE_UNAVAILABLE');
  if (!exact(d, id)) return ctx.reject('INVALID_PARCEL');
  const { attributes: a, geometry } = d.features[0];
  const numbers = [
    'anumber',
    'section',
    'township',
    'range',
    'range_dir',
    'emv_land',
    'emv_bldg',
    'emv_total',
  ];
  if (
    fields.some(
      (k) =>
        a[k] != null &&
        (numbers.includes(k)
          ? !Number.isSafeInteger(a[k])
          : k === 'acres_deed'
            ? !Number.isFinite(a[k])
            : typeof a[k] !== 'string'),
    )
  )
    return ctx.reject('INVALID_FIELDS');
  if (!a.anumber || a.anumber === -9999) return ctx.skip('NO_NUMBERED_SITE');
  const site = address(a);
  if (!site || a.anumber < 0) return ctx.reject('INVALID_SITUS');
  const rings = geometry?.rings;
  if (
    d.geometryType !== 'esriGeometryPolygon' ||
    d.spatialReference?.wkid !== 4326
  )
    return ctx.reject('INVALID_SPATIAL_REFERENCE');
  // Area-weighted centroid in the returned WGS84 coordinate plane.
  const center = boundary(rings);
  if (!center) return ctx.reject('INVALID_BOUNDARY');
  if (center.hole) return ctx.block('UNSUPPORTED_INTERIOR_RING');
  const survey = (n) => (n > 0 ? String(n) : null);
  const location = {
    ...center,
    lot: /^(?:UNIT|UNT)$/i.test(a.lot) ? null : a.lot?.trim() || null,
    block: a.block?.trim() || null,
    section: survey(a.section),
    township: survey(a.township),
    range:
      a.range > 0
        ? String(a.range) +
          (a.range_dir === 0 ? 'W' : a.range_dir === 1 ? 'E' : '')
        : null,
  };
  const plat = a.plat_name?.trim();
  const legal = [
    location.lot && 'Lot ' + location.lot,
    location.block && 'Block ' + location.block,
    plat,
  ]
    .filter(Boolean)
    .join(', ');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  };
  if (plat) property.subdivision = plat;
  if (a.emv_bldg > 0) property.build_status = 'Improved';
  const use = clean(a.useclass1);
  if (use === '1A/4BB(1) RESIDENTIAL SINGLE UNIT') {
    property.property_usage_type = 'Residential';
    if (clean(a.useclass2) === 'SINGLE FAMILY' && a.emv_bldg > 0)
      property.property_type = 'SingleFamily';
  }
  if (use === '2A AGRICULTURAL') property.property_usage_type = 'Agricultural';
  const acres = a.acres_deed;
  if (acres < 0 && acres !== -9999) return ctx.reject('INVALID_ACREAGE');
  const { begin, link, put, trace } = writer(ctx, req, 'parcel');
  await begin();
  trace('county_pin', 'property', 'parcel_identifier');
  for (const [key, field] of Object.entries({
    st_name: 'street_name',
    st_pre_typ: 'street_name',
    st_pre_dir: 'street_pre_directional_text',
    st_pos_dir: 'street_post_directional_text',
    st_pos_typ: 'street_suffix_type',
    anumber: 'street_number',
    co_name: 'county_name',
    postcomm: 'city_name',
    zip: 'postal_code',
    zip4: 'plus_four_postal_code',
    state_code: 'state_code',
    sub_id1: 'unit_identifier',
  }))
    if (a[key] && site[field]) trace(key, 'normalized_address', field);
  for (const key of ['section', 'township', 'range', 'lot', 'block'])
    if (location[key]) trace(key, 'location', key);
  for (const key of ['lot', 'block', 'plat_name'])
    if (key === 'plat_name' ? plat : location[key])
      trace(key, 'property', 'property_legal_description_text');
  if (plat) trace('plat_name', 'property', 'subdivision');
  if (property.property_usage_type)
    trace('useclass1', 'property', 'property_usage_type');
  if (property.property_type === 'SingleFamily')
    trace('useclass2', 'property', 'property_type');
  if (property.build_status) trace('emv_bldg', 'property', 'build_status');
  for (const field of ['latitude', 'longitude'])
    ctx.map('parcel', ['features', 0, 'geometry', 'rings'], {
      entity: 'location',
      field,
    });
  await put('property', property);
  await link(
    'property_has_address',
    'property',
    await put('normalized_address', site),
  );
  await link(
    'property_has_location',
    'property',
    await put('location', location),
  );
  await link(
    'property_has_file',
    'property',
    await put('file', {
      name: 'MnGeo Olmsted parcel ' + id + '.json',
      original_url: href(req),
    }),
  );
  trace('county_pin', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await put('parcel', { parcel_identifier: id }),
  );
  for (const [i, ring] of rings.entries()) {
    const name = 'geometry_' + i;
    const polygon = ring.map(([longitude, latitude]) => ({
      longitude,
      latitude,
    }));
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    });
    await link(
      'parcel_has_geometry',
      'parcel',
      await put('geometry', { polygon }, name),
    );
  }
  if (acres > 0) {
    const lot = {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560) || null,
      lot_type:
        acres > 0.25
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
    };
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      if (lot[field]) trace('acres_deed', 'lot', field);
    await link('property_has_lot', 'property', await put('lot', lot));
  }
}
