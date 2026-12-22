// Pittsfield Charter Township, Washtenaw County. The space in the PIN is significant.
const fields =
  'PIN,PROP_STREET,PROP_CITY,PROP_STATE,PROP_ZIP,TAX_YEAR,ASSESSED_VALUE,PROP_STREET_NUM,UNIT_APT_NUM,STATUS_DESC,PROP_CLASS_DESCRIPTION,LEGAL_DESCRIPTION,STATEDAREA,TAXABLE_VALUE,BUILDING_ASSESSMENT,HOMESTEA_PCT'.split(
    ',',
  );
const isParcel = (id) =>
  typeof id === 'string' && /^L -12-[0-9]{2}-[0-9]{3}-[0-9]{3}$/.test(id);
function request(id) {
  return {
    url: 'https://services1.arcgis.com/ZyuQAFDZ3HsELH0k/arcgis/rest/services/Parcels/FeatureServer/144/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN='" + id + "'"],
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
    row?.PIN === id &&
    Object.keys(row).length === fields.length &&
    fields.every((k) => Object.hasOwn(row, k))
  );
}
const clean = (v) => (v ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
const unknown =
  /\b(?:UNKNOWN|REDACTED|UNDEFINED|NONE|NULL|VACANT|TBD|N\/?A|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDETERMINED|VARIOUS|MULTIPLE|ADDRESS|NO SITE|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|NO CITY|MULTI|XX+)\b/;
const directions = /^(N|S|W|E|NW|NE|SW|SE)$/;
const types =
  'Ave Blvd Cir Ct Dr Hwy Ln Pkwy Pl Rd Sq St Ter Trl Way Xing Run Path Loop Grv Blf Vw Trce Pass Rdg Lk Plz Pt'.split(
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
  if (
    ['PROP_STREET', 'PROP_ZIP', 'UNIT_APT_NUM', 'PROP_CITY', 'PROP_STATE'].some(
      (k) => a[k] != null && typeof a[k] !== 'string',
    )
  )
    return null;
  const city = clean(a.PROP_CITY),
    street = clean(a.PROP_STREET),
    unitText = clean(a.UNIT_APT_NUM);
  if (
    clean(a.PROP_STATE) !== 'MI' ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^4[89]\d{3}(-\d{4})?$/.test(clean(a.PROP_ZIP)) ||
    [street, city, unitText].some((s) => unknown.test(s))
  )
    return null;
  const marker =
    /(?:^| )(?:(?:APT|UNIT|SUITE|STE) |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/;
  const embedded = marker.exec(street);
  const separate = unitText.replace(/^(?:(?:UNIT|SUITE|STE|APT) |# ?)/, '');
  if (
    unitText &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(separate) ||
      (embedded && embedded[1] !== separate))
  )
    return null;
  const unit = embedded?.[1] || separate || null;
  if (unit && /^(?:UNIT|APT|SUITE|STE|0+)$/.test(unit)) return null;
  const words = street.replace(marker, '').split(' ');
  const number = words.shift();
  if (
    !/^[1-9]\d{0,5}$/.test(number) ||
    /^9{5,}$/.test(number) ||
    (a.PROP_STREET_NUM != null && a.PROP_STREET_NUM !== Number(number))
  )
    return null;
  const pre =
    words.length > 2 && directions.test(words[0]) ? words.shift() : null;
  const post =
    words.length > 2 && directions.test(words.at(-1)) ? words.pop() : null;
  const last = words.pop();
  const suffix = spelled[last] || types.find((t) => t.toUpperCase() === last);
  const name = words.join(' ');
  if (
    !suffix ||
    (name.length > 1 && /^(?:N|S|E|W) /.test(name)) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:P[ .]*O[ .]*BOX|APT|UNIT|STE|SUITE|LOT|BLDG|BOX|FLOOR|FL|RM)\b/.test(
      name,
    ) ||
    /\b\d+$/.test(name)
  )
    return null;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: city,
    state_code: 'MI',
    county_name: 'Washtenaw',
    country_code: 'US',
    postal_code: clean(a.PROP_ZIP).slice(0, 5),
    plus_four_postal_code: clean(a.PROP_ZIP).slice(6) || null,
    route_number: null,
  };
}

function inExtent(x, y) {
  // Rounded outwards from the published layer extent. Never use road coordinates as parcel coordinates.
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= -83.79 &&
    x <= -83.65 &&
    y >= 42.16 &&
    y <= 42.27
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
    captures[0]?.name !== 'parcels'
  )
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const req = captures[0].request;
  const id =
    archive.request_identifier ??
    /^PIN='([^']+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
  if (
    !isParcel(id) ||
    !matches(req, id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH');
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
    typeof a.PROP_STREET === 'string' &&
    !/^\d/.test(clean(a.PROP_STREET)) &&
    !a.PROP_STREET_NUM
  )
    return ctx.skip('NO_NUMBERED_SITE');
  const site = address(a);
  if (!site) return ctx.reject('INVALID_OR_CONFLICTING_SITUS');
  const p = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const location = {
    latitude: c.y,
    longitude: c.x,
    township: null,
    range: null,
    section: null,
    lot: null,
    block: null,
  };

  if (a.STATUS_DESC !== 'ACTIVE')
    return ctx.reject('UNCONFIRMED_ACTIVE_PARCEL');
  if (
    [a.LEGAL_DESCRIPTION, a.PROP_CLASS_DESCRIPTION].some(
      (v) => v != null && typeof v !== 'string',
    )
  )
    return ctx.reject('INVALID_PROPERTY_TEXT');
  const legal = a.LEGAL_DESCRIPTION?.trim() || '';
  if (legal.length >= 4000) return ctx.reject('TRUNCATED_LEGAL_DESCRIPTION');
  p.property_legal_description_text = legal || null;
  const classification = clean(a.PROP_CLASS_DESCRIPTION);
  const use = /^(AGRICULTURAL|COMMERCIAL|INDUSTRIAL|RESIDENTIAL)\b/.exec(
    classification,
  )?.[1];
  if (use) p.property_usage_type = use[0] + use.slice(1).toLowerCase();
  if (/\bVACANT$/.test(classification)) p.build_status = 'VacantLand';
  if (/\bIMPROVED$/.test(classification)) p.build_status = 'Improved';
  // Copy only explicit survey references. PIN components are not legal lot numbers.
  const survey = [
    ...legal.matchAll(
      /\bSEC(?:TION)?\.? +(\d{1,2})[, ]+T(\d{1,2}[NS])[ -]+R(\d{1,2}[EW])\b/gi,
    ),
  ];
  if (survey.length === 1 && +survey[0][1] >= 1 && +survey[0][1] <= 36) {
    location.section = survey[0][1];
    location.township = survey[0][2];
    location.range = survey[0][3];
  }
  const plat = [...legal.matchAll(/\bLOT +(\d+) +(?:BLK|BLOCK)\.? +(\d+)\b/gi)];
  if (
    plat.length === 1 &&
    !/\b(?:LOT|LOTS)\b/i.test(legal.slice(0, plat[0].index))
  ) {
    location.lot = plat[0][1];
    location.block = plat[0][2];
  }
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

  // An unlabelled area alone does not establish units. Require matching legal acreage.
  const sizes = [...legal.matchAll(/(?:^|\s)(\d*\.?\d+) +AC(?:RES?)?\b/gi)];
  const acres =
    typeof a.STATEDAREA === 'string' &&
    /^\d*\.?\d+$/.test(a.STATEDAREA) &&
    sizes.length === 1 &&
    Number(sizes[0][1]) === Number(a.STATEDAREA)
      ? Number(a.STATEDAREA)
      : null;
  const original_url =
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  if (
    archive.sourceUrl != null &&
    (typeof archive.sourceUrl !== 'string' ||
      archive.sourceUrl.replace(/\+/g, '%20') !== original_url)
  )
    return ctx.reject('PARCEL_URL_MISMATCH');
  const file = {
    name: 'Pittsfield Township equalization parcel ' + id,
    original_url,
  };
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
  trace('PIN', 'property', 'parcel_identifier');

  for (const field of ['build_status', 'property_usage_type'])
    if (p[field]) trace('PROP_CLASS_DESCRIPTION', 'property', field);
  if (legal)
    trace('LEGAL_DESCRIPTION', 'property', 'property_legal_description_text');
  for (const field of ['section', 'township', 'range', 'lot', 'block'])
    if (location[field]) trace('LEGAL_DESCRIPTION', 'location', field);
  for (const [field, key] of Object.entries({
    street_number: 'PROP_STREET',
    street_name: 'PROP_STREET',
    street_pre_directional_text: 'PROP_STREET',
    street_suffix_type: 'PROP_STREET',
    street_post_directional_text: 'PROP_STREET',
    unit_identifier: clean(a.UNIT_APT_NUM) ? 'UNIT_APT_NUM' : 'PROP_STREET',
    city_name: 'PROP_CITY',
    state_code: 'PROP_STATE',
    postal_code: 'PROP_ZIP',
    plus_four_postal_code: 'PROP_ZIP',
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
  trace('PIN', 'parcel', 'parcel_identifier');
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
      if (lot[field]) {
        trace('STATEDAREA', 'lot', field);
        trace('LEGAL_DESCRIPTION', 'lot', field);
      }
    await link('property_has_lot', 'property', await put('lot', lot));
  }
}
