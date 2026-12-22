const required = ['parcels'];
const isPin = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);

const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const placeholder =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => placeholder.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:IL |US |ILLINOIS )?(?:HWY|HIGHWAY|ROUTE|RT|RTE) \d+[A-Z]?$/.test(
        name,
      )) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalid;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:IL |US |ILLINOIS )?(?:HWY|HIGHWAY|ROUTE|RT|RTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.body == null &&
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

const invalid = Symbol('invalid'),
  transient = Symbol('transient');
function evidence(ctx, name, expected) {
  const capture = ctx.input.captures.captures.find((c) => c.name === name);
  if (!sameRequest(capture?.request, expected)) throw invalid;
  const text = ctx.readCaptureBytes(name).toString();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) throw transient;
  if (!data || data.error || data.exceededTransferLimit) throw invalid;
  return data;
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const names = archive.captures.map((c) => c?.name).sort();
  if (
    names.length !== required.length ||
    names.some((n, i) => n !== required[i])
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (names.some((n) => !ctx.input.capture_documents?.[n]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  let record;
  try {
    record = verify(ctx, archive);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    if (e === transient) return ctx.retry('SOURCE_TEMPORARY');
    throw e;
  }
  if (record.skip) return ctx.skip(record.skip);
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const req = (n) => 'source_http_request_' + n;
  for (const c of archive.captures) {
    await ctx.writeJson(req(c.name), c.request);
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    );
  }
  async function entity(type, value, source = required[0], name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, req(source));
    return name;
  }
  await write(ctx, record, entity, link);
}
const fields = [
  'ParcelNumber',
  'County',
  'LegalDescription',
  'ParcelArea',
  'Latitude',
  'Longitude',
  'SiteAddress',
  'SiteState',
  'SiteCity',
  'SiteZip',
  'SiteAddressHouseNumber',
  'SiteAddressPrefixDirectional',
  'SiteAddressStreetName',
  'SiteAddressStreetSuffix',
  'SiteAddressPostDirectional',
  'SiteAddressUnitNumber',
  'SiteAddressCity',
  'SiteAddressZip',
  'SiteAddressZip4',
];
function request(id) {
  return {
    url: 'https://services1.arcgis.com/6iYC5AXXYapRVNzl/arcgis/rest/services/McHenry_County_TaxParcels/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["ParcelNumber='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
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
    data.spatialReference?.wkid === 4326 &&
    a?.ParcelNumber === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
// ArcGIS outer rings are clockwise. Do not publish holes as standalone parcels.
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
          p[0] < -88.70743 ||
          p[0] > -88.19824 ||
          p[1] < 42.1534 ||
          p[1] > 42.49519,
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
async function writeBoundary(ctx, { a, polygons, size }, entity, link) {
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  trace('ParcelNumber', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.ParcelNumber }),
  );
  for (const [i, polygon] of polygons.entries()) {
    const name = 'geometry_' + i;
    ctx.map('parcels', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    });
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', { polygon }, 'parcels', name),
    );
  }
  if (size != null) {
    for (const field of ['lot_type', 'lot_size_acre', 'lot_area_sqft'])
      trace('ParcelArea', 'lot', field);
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_size_acre: size,
        lot_area_sqft: Math.round(size * 43560),
        lot_type:
          size > 0.25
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
      }),
    );
  }
}

function verify(ctx, archive) {
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const id =
    archive.request_identifier ?? /^ParcelNumber='([0-9-]+)'$/.exec(where)?.[1];
  if (
    !isPin(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  const req = request(id),
    data = evidence(ctx, 'parcels', req);
  if (!exact(data, id)) throw invalid;
  const a = data.features[0].attributes;
  if (
    fields.some(
      (k) =>
        !['Latitude', 'Longitude', 'ParcelArea'].includes(k) &&
        a[k] !== null &&
        typeof a[k] !== 'string',
    )
  )
    throw invalid;
  if (clean(a.County) !== 'MCHENRY COUNTY') throw invalid;
  if (
    !clean(a.SiteAddress) &&
    !clean(a.SiteAddressHouseNumber) &&
    !clean(a.SiteAddressStreetName)
  )
    return { skip: 'NO_SITUS' };
  const val = (k) => clean(a['SiteAddress' + k]);
  const components = [
    'HouseNumber',
    'PrefixDirectional',
    'StreetName',
    'StreetSuffix',
    'PostDirectional',
  ].map(val);
  const number = components[0],
    line = components.filter(Boolean).join(' '),
    unit = val('UnitNumber').replace(/^(?:APT |UNIT |SUITE |STE |# ?)/, '');
  const raw = clean(a.SiteAddress);
  if (
    !line ||
    !number ||
    !val('City') ||
    !/^60\d{3}$/.test(val('Zip')) ||
    clean(a.SiteState) !== 'IL' ||
    clean(a.SiteCity) !== val('City') ||
    clean(a.SiteZip) !== val('Zip') ||
    (val('Zip4') && !/^\d{4}$/.test(val('Zip4'))) ||
    (val('UnitNumber') && !unit) ||
    (raw !== line &&
      (!unit ||
        !['', 'UNIT ', 'APT ', 'STE ', 'SUITE ', '#', '# '].some(
          (marker) => raw === line + ' ' + marker + unit,
        )))
  )
    throw invalid;
  const site = {
    ...address(
      ...components,
      unit,
      val('City'),
      val('Zip'),
      clean(a.SiteState),
    ),
    plus_four_postal_code: val('Zip4') || null,
    county_name: 'McHenry',
  };
  const polygons = boundaries(data);
  if (
    !polygons ||
    !Number.isFinite(a.Latitude) ||
    !Number.isFinite(a.Longitude) ||
    a.Latitude < 42.1534 ||
    a.Latitude > 42.49519 ||
    a.Longitude < -88.70743 ||
    a.Longitude > -88.19824
  )
    throw invalid;
  // The native State Plane layer (EPSG:3435) measures parcel area in square feet.
  const sqft = a.ParcelArea;
  if (
    sqft != null &&
    (!Number.isFinite(sqft) ||
      !Number.isSafeInteger(Math.round(sqft)) ||
      sqft < 1)
  )
    throw invalid;
  const legal = a.LegalDescription?.trim() || null;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  const location = {
    latitude: a.Latitude,
    longitude: a.Longitude,
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  };
  // Reject ambiguous multi-lot parses. The full legal text remains intact.
  const lots = [
    ...(legal || '').matchAll(
      /(?:^|[^A-Z])(?:LT|LOT)\s*([0-9]+[A-Z]?)(?=\s|$)/gi,
    ),
  ];
  if (
    lots.length === 1 &&
    !/\b(?:AND|THRU|TO|LOTS|LTS|PT|PART)\b|[&,]/i.test(legal)
  ) {
    location.lot = lots[0][1];
    location.block = /\bBLK\s+([A-Z0-9]+)\b/i.exec(legal)?.[1] ?? null;
  }
  return {
    a,
    site,
    property,
    location,
    polygons,
    size: sqft == null ? null : sqft / 43560,
    file: { name: 'McHenry County tax parcel ' + id, original_url: href(req) },
  };
}
async function write(ctx, r, entity, link) {
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  const { property, location, site, file } = r;
  for (const [key, field] of Object.entries({
    SiteAddressHouseNumber: 'street_number',
    SiteAddressPrefixDirectional: 'street_pre_directional_text',
    SiteAddressStreetName: 'street_name',
    SiteAddressStreetSuffix: 'street_suffix_type',
    SiteAddressPostDirectional: 'street_post_directional_text',
    SiteAddressUnitNumber: 'unit_identifier',
    SiteAddressCity: 'city_name',
    SiteState: 'state_code',
    SiteAddressZip: 'postal_code',
    SiteAddressZip4: 'plus_four_postal_code',
    County: 'county_name',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  if (site.route_number)
    trace('SiteAddressStreetName', 'normalized_address', 'route_number');
  trace('ParcelNumber', 'property', 'parcel_identifier');
  if (property.property_legal_description_text)
    trace('LegalDescription', 'property', 'property_legal_description_text');
  for (const f of ['lot', 'block'])
    if (location[f]) trace('LegalDescription', 'location', f);
  trace('Latitude', 'location', 'latitude');
  trace('Longitude', 'location', 'longitude');
  await entity('property', property);
  for (const [type, name, value] of [
    ['address', 'normalized_address', site],
    ['location', 'location', location],
    ['file', 'file', file],
  ])
    await link('property_has_' + type, 'property', await entity(name, value));
  await writeBoundary(ctx, r, entity, link);
}
