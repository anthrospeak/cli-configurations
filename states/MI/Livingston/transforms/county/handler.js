// Public regional subset credited to Livingston County IT/GIS. Only P_ fields describe the site.
const fields =
  'Long_PID,P_ADDR_F,P_ADDR,P_PREFIX,P_ROAD,P_CITY,P_STATE,P_ZIP,CLASS_DESC,ZONING,LEGAL,GIS_Acres,ASSESS_VAL,TAXABL_VAL,PRE_PCT'.split(
    ',',
  );
const isParcel = (id) =>
  typeof id === 'string' && /^\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);
function request(id) {
  return {
    url: 'https://services2.arcgis.com/PrYwGqAi1wKjoFb1/arcgis/rest/services/Livingston_County_Parcels/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["Long_PID='" + id + "'"],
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
  const row = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    row?.Long_PID === id &&
    Object.keys(row).length === fields.length &&
    fields.every((k) => Object.hasOwn(row, k))
  );
}
// Compare the printed site against all street components. An omitted suffix stays absent.
const clean = (s) => (s ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
const unknown =
  /\b(?:UNKNOWN|REDACTED|UNDEFINED|NONE|NULL|VACANT|TBD|N\/?A|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDETERMINED|VARIOUS|MULTIPLE|ADDRESS|NO SITE|NOT ASSIGNED|NOT AVAILABLE|X+)\b/;
const directions = /^(N|S|W|E|NW|NE|SW|SE)$/;
const types =
  'Ave Blvd Cir Ct Dr Hwy Ln Pkwy Pl Rd Sq St Ter Trl Way Xing Run Path Loop'.split(
    ' ',
  );
const spelled = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
};
function address(a) {
  const number = clean(a.P_ADDR),
    pre = clean(a.P_PREFIX),
    city = clean(a.P_CITY),
    zip = clean(a.P_ZIP);
  const road = clean(a.P_ROAD),
    printed = clean(a.P_ADDR_F);
  const line = [number, pre, road].filter(Boolean).join(' ');
  // A marked unit may be part of the road or follow it on the printed line.
  if (printed !== line && !printed.startsWith(line + ' ')) return null;
  const marker = / (?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/;
  const unit = marker.exec(printed)?.[1];
  if (printed !== line && printed.replace(marker, '') !== line) return null;
  const street = road.replace(marker, '');
  if (
    !/^[1-9]\d{0,5}$/.test(number) ||
    /^9{5,}$/.test(number) ||
    clean(a.P_STATE) !== 'MI' ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    /^(?:MI|MICHIGAN|USA|RESTRICTED|UNINCORPORATED)$/.test(city) ||
    !/^4[89]\d{3}(-\d{4})?$/.test(zip) ||
    (pre && !directions.test(pre)) ||
    [printed, city].some((x) => unknown.test(x)) ||
    (unit && /^(?:UNIT|APT|SUITE|STE|0+)$/.test(unit))
  )
    return null;
  const words = street.split(' ');
  const post =
    words.length > 2 && directions.test(words.at(-1)) ? words.pop() : null;
  const last = words.at(-1);
  const suffix = spelled[last] || types.find((t) => t.toUpperCase() === last);
  if (suffix) words.pop();
  const name = words.join(' ');
  if (
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /(?:^| )\d+$/.test(name) ||
    /\b(?:P[ .]*O[ .]*BOX|APT|UNIT|STE|SUITE|LOT|BLDG|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    )
  )
    return null;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit || null,
    city_name: city,
    state_code: 'MI',
    county_name: 'Livingston',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    route_number: null,
  };
}

function property(a) {
  // The published LEGAL field is limited to 254 characters. Do not publish a clipped legal description.
  const legal = a.LEGAL?.trim(),
    zoning = a.ZONING?.trim();
  const p = {
    parcel_identifier: a.Long_PID,
    property_type: 'LandParcel',
    property_legal_description_text:
      legal && a.LEGAL.length < 254 && !unknown.test(legal.toUpperCase())
        ? legal
        : null,
  };
  if (zoning && !unknown.test(zoning.toUpperCase())) p.zoning = zoning;
  const [use, status] = clean(a.CLASS_DESC).split('-');
  const usage = {
    AG: 'Agricultural',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    RESIDENTIAL: 'Residential',
  };
  if (usage[use]) p.property_usage_type = usage[use];
  if (status === 'IMPROVED') p.build_status = 'Improved';
  if (status === 'VACANT') p.build_status = 'VacantLand';
  if (status === 'CONDOMINIUMS') p.ownership_estate_type = 'Condominium';
  return p;
}

function inExtent(x, y) {
  // Rounded outwards from the published layer extent. Never use road coordinates as parcel coordinates.
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= -83.93 &&
    x <= -83.67 &&
    y >= 42.6 &&
    y <= 42.79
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
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    captures = archive?.captures;
  if (
    !Array.isArray(captures) ||
    captures.length !== 1 ||
    captures[0]?.name !== 'parcels' ||
    captures[0].type !== 'json' ||
    captures[0].path !== 'captures/parcels.json'
  )
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const req = captures[0].request;
  const id =
    archive.request_identifier ??
    /^Long_PID='([^']+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
  if (
    !isParcel(id) ||
    !matches(req, id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH');
  const original_url =
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  if (archive.sourceUrl !== original_url)
    return ctx.reject('PARCEL_SOURCE_URL_MISMATCH');
  let data;
  try {
    data = JSON.parse(await ctx.readCapture('parcels'));
  } catch {
    return ctx.reject('MALFORMED_PARCEL_CAPTURE');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('PARCEL_SERVICE_UNAVAILABLE');
  if (!exact(data, id)) return ctx.reject('CONFLICTING_OR_INCOMPLETE_PARCEL');
  const { attributes: a, centroid: c } = data.features[0];
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !inExtent(c?.x, c?.y)
  )
    return ctx.reject('INVALID_PARCEL_CENTROID');
  if (
    fields.some(
      (k) =>
        (k.startsWith('P_') || ['CLASS_DESC', 'ZONING', 'LEGAL'].includes(k)) &&
        a[k] !== null &&
        typeof a[k] !== 'string',
    )
  )
    return ctx.reject('INVALID_PARCEL_TEXT');
  if (clean(a.P_ADDR) === '0' && /^0(?: |$)/.test(clean(a.P_ADDR_F)))
    return ctx.skip('NO_NUMBERED_SITE');
  const site = address(a);
  if (!site) return ctx.reject('INVALID_OR_CONFLICTING_SITUS');
  const p = property(a);
  if (p.ownership_estate_type === 'Condominium' && !site.unit_identifier)
    return ctx.reject('MISSING_CONDOMINIUM_UNIT');
  const location = {
    latitude: c.y,
    longitude: c.x,
    township: null,
    range: null,
    section: null,
    lot: null,
    block: null,
  };
  // Esri exterior rings are clockwise. The schema cannot represent interior holes.
  const rings = data.features[0].geometry?.rings;
  if (!Array.isArray(rings) || !rings.length)
    return ctx.reject('MISSING_BOUNDARY');
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (pt) => !Array.isArray(pt) || pt.length !== 2 || !inExtent(...pt),
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return ctx.reject('INVALID_RING');
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
    if (area === 0) return ctx.reject('DEGENERATE_RING');
    if (area < 0) return ctx.block('UNSUPPORTED_INTERIOR_RING');
  }
  const acres = a.GIS_Acres;
  if (acres != null && (!Number.isFinite(acres) || acres < 0))
    return ctx.reject('INVALID_ACREAGE');
  const file = { name: 'Livingston County IT/GIS parcel ' + id, original_url };
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  const source = 'source_http_request_parcels';
  async function link(type, from, to) {
    await ctx.writeRelationship({
      type,
      from,
      to,
      name: 'rel_' + type + '_' + from + '_' + to,
    });
  }
  async function put(type, value, name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  trace('Long_PID', 'property', 'parcel_identifier');
  if (p.property_legal_description_text)
    trace('LEGAL', 'property', 'property_legal_description_text');
  if (p.zoning) trace('ZONING', 'property', 'zoning');
  for (const field of [
    'build_status',
    'property_usage_type',
    'ownership_estate_type',
  ])
    if (p[field]) trace('CLASS_DESC', 'property', field);
  for (const [field, key] of Object.entries({
    street_number: 'P_ADDR',
    street_name: 'P_ROAD',
    street_pre_directional_text: 'P_PREFIX',
    street_suffix_type: 'P_ROAD',
    street_post_directional_text: 'P_ROAD',
    unit_identifier: 'P_ADDR_F',
    city_name: 'P_CITY',
    state_code: 'P_STATE',
    postal_code: 'P_ZIP',
    plus_four_postal_code: 'P_ZIP',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  for (const [k, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcels', ['features', 0, 'centroid', k], {
      entity: 'location',
      field,
    });
  await ctx.writeJson(source, req);
  await put('property', p);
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
  await link('property_has_file', 'property', await put('file', file));
  trace('Long_PID', 'parcel', 'parcel_identifier');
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
    ctx.map('parcels', ['features', 0, 'geometry', 'rings', i], {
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
      if (lot[field]) trace('GIS_Acres', 'lot', field);
    await link('property_has_lot', 'property', await put('lot', lot));
  }
}
