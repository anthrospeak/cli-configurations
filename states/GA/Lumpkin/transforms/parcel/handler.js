// GIS WebTech, Lumpkin County Parcels (2025). Use the padded map and lot
// string exactly as printed. Omit the owner, mailing fields and ZCTA overlay.
const url =
  'https://services6.arcgis.com/BAJNi3EgCdtQ1BCG/arcgis/rest/services/Lumpkin_2025Parcels/FeatureServer/0/query';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)[A-Z0-9]{3,6} {1,4}[0-9]{3}[A-Z0-9]{0,6}$/.test(id) &&
  id.indexOf(' ') + id.match(/ +/)[0].length === 7;
function query(id) {
  return {
    where: ["PARCEL_NO='" + id + "'"],
    outFields: [
      'PARCEL_NO,PARCEL_N_1,parcel_n_2,HOUSE_NO,STREET_NAM,UNIT,LEGAL_DESC,TOTALACRES,GIS_ACRES',
    ],
    returnGeometry: ['true'],
    outSR: ['4326'],
    resultRecordCount: ['2'],
    f: ['json'],
  };
}
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => text(v).toUpperCase();
function line(value) {
  const suffixes = {
    STREET: 'ST',
    ROAD: 'RD',
    TRAIL: 'TRL',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
    COVE: 'CV',
    TRACE: 'TRCE',
    RIDGE: 'RDG',
    POINT: 'PT',
  };
  return upper(value).replace(
    /\b[A-Z]+(?=(?: [1-9]\d*[A-Z]?)?$)/,
    (end) => suffixes[end] || end,
  );
}
function address(value) {
  const words = line(value).split(' '),
    number = words.shift();
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const suffixes =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'.split(
      ' ',
    );
  const unit =
    /^(?:UNIT|APT|STE|SUITE)$/.test(words.at(-2)) &&
    /^[A-Z0-9][A-Z0-9-]*$/.test(words.at(-1))
      ? words.splice(-2)[1]
      : /^#[A-Z0-9][A-Z0-9-]*$/.test(words.at(-1))
        ? words.pop().slice(1)
        : null;
  const longPost = { EAST: 'E', WEST: 'W', NORTH: 'N', SOUTH: 'S' };
  const post = direction.test(words.at(-1))
    ? words.pop()
    : /^(?:HIGHWAY|HWY) \d+[A-Z]? (?:EAST|WEST|NORTH|SOUTH)$/.test(
          words.join(' '),
        )
      ? longPost[words.pop()]
      : null;
  const pre = direction.test(words[0]) ? words.shift() : null;
  const type = suffixes.find((s) => upper(s) === words.at(-1));
  if (type) words.pop();
  const name = words.join(' ');
  const route = /^(?:HIGHWAY|HWY) (\d+[A-Z]?)$/.exec(name);
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    (!type && !route) ||
    !/^[A-Z0-9 '-]*[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(UNIT|BLDG|STE|APT|SUITE|UNKNOWN|UNK|UNASSIGNED|TBD|TBA|MISSING|UNNAMED|NA|NOT ASSIGNED|NO NAME|ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX|P O BOX|REDACTED|UNDEFINED|NO STREET|NO NAME|NONAME|NOT PROVIDED|NOT APPLICABLE|NOT KNOWN|NOT SET|TEST|VARIOUS|PENDING|NOT AVAILABLE|NO SITE|UNADDRESSED|UNLOCATED|PARCEL|N A|X+)\b/.test(
      name,
    ) ||
    (unit &&
      /^(?:0+|NONE|NA|UNKNOWN|TBD|TBA|NULL|UNK|UNASSIGNED|REDACTED|MISSING|PENDING|UNIT|APT|STE|SUITE|X+)$/.test(
        unit,
      ))
  )
    throw new InvalidEvidence('INVALID_SITE_ADDRESS');
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: route?.[1] || null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Lumpkin',
  };
}

function parcel(data, id) {
  const feature = data?.features?.[0],
    a = feature?.attributes;
  if (
    !data ||
    data.error ||
    data.exceededTransferLimit ||
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.PARCEL_NO !== id
  )
    throw new InvalidEvidence('INVALID_PARCEL_RECORD');
  // This layer contains two further parcel keys from the publisher's joins.
  for (const key of ['PARCEL_N_1', 'parcel_n_2']) {
    if (
      !Object.hasOwn(a, key) ||
      (a[key] != null && typeof a[key] !== 'string') ||
      (text(a[key]) && text(a[key]) !== 'NULL' && a[key] !== id)
    )
      throw new InvalidEvidence('CONFLICTING_PARCEL_KEYS');
  }
  if (
    !Number.isSafeInteger(a.HOUSE_NO) ||
    a.HOUSE_NO <= 0 ||
    typeof a.STREET_NAM !== 'string' ||
    /^\d+\s/.test(text(a.STREET_NAM)) ||
    !Object.hasOwn(a, 'UNIT') ||
    (a.UNIT != null && typeof a.UNIT !== 'string') ||
    (a.LEGAL_DESC != null && typeof a.LEGAL_DESC !== 'string')
  )
    throw new InvalidEvidence('INVALID_SITE_FIELDS');
  const site = address(a.HOUSE_NO + ' ' + a.STREET_NAM);
  const unit = upper(a.UNIT).replace(/^(?:UNIT |APT |STE |SUITE |# ?)/, '');
  if ((!unit || unit === 'NULL') && upper(a.UNIT) !== unit)
    throw new InvalidEvidence('INVALID_UNIT');
  if (unit && unit !== 'NULL') {
    if (
      !/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) ||
      /^(?:0+|NONE|NA|UNKNOWN|TBD|TBA|UNK|REDACTED|UNASSIGNED|MISSING|PENDING|UNIT|STE|APT|SUITE|X+)$/.test(
        unit,
      ) ||
      (site.unit_identifier && site.unit_identifier !== unit)
    )
      throw new InvalidEvidence('CONFLICTING_SITE_UNITS');
    site.unit_identifier = unit;
  }
  const legal =
    upper(a.LEGAL_DESC) === 'NULL' ? '' : (a.LEGAL_DESC ?? '').trim();
  const units = [
    ...upper(legal).matchAll(/\b(?:UNIT|APT|SUITE)\s+#?([A-Z0-9-]+)\b/g),
  ];
  if (
    units.length &&
    (units.length !== 1 || units[0][1] !== site.unit_identifier)
  )
    throw new InvalidEvidence('CONFLICTING_SITE_UNITS');
  const rings = feature.geometry?.rings;
  if (!Array.isArray(rings) || !rings.length)
    throw new InvalidEvidence('MISSING_BOUNDARY');
  return { a, site, legal, rings };
}
// Rounded out to include the full GIS feature layer extent.
function point(longitude, latitude) {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 34.41611 ||
    latitude > 34.74117 ||
    longitude < -84.19173 ||
    longitude > -83.82118
  )
    throw new InvalidEvidence('INVALID_COORDINATE');
  return { latitude, longitude };
}
function writer({ writeRelationship, writeJson, input }, capture) {
  const req = 'source_http_request';
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  async function entity(type, data, index = '') {
    const name = type + index;
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, req);
    return name;
  }
  async function property(fields, site, location, name, original_url) {
    await writeJson(req, capture.request);
    const doc = input.capture_documents?.[capture.name];
    await link('source_http_request_has_source_document', req, doc);
    await entity('property', fields);
    await link(
      'property_has_address',
      'property',
      await entity('normalized_address', site),
    );
    await link(
      'property_has_location',
      'property',
      await entity('location', location),
    );
    await link(
      'property_has_file',
      'property',
      await entity('file', { name, original_url, file_format: null }),
    );
  }
  return { property, link, entity };
}

class InvalidEvidence extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function parseEvidence(raw) {
  try {
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new InvalidEvidence('INVALID_CAPTURE_JSON');
    throw error;
  }
}

export async function handler(ctx) {
  const { captures, capture_documents: docs } = ctx.input;
  if (!Array.isArray(captures?.captures) || !captures.captures.length)
    return ctx.reject('MISSING_CAPTURES');
  const names = captures.captures.map((c) => c?.name);
  if (
    names.some((n) => typeof n !== 'string' || !n) ||
    new Set(names).size !== names.length
  )
    return ctx.reject('INVALID_CAPTURE_NAMES');
  if (!docs || names.some((name) => !Object.hasOwn(docs, name) || !docs[name]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  try {
    return await transform(ctx);
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject(error.code);
    throw error;
  }
}

async function transform(ctx) {
  const captures = ctx.input.captures.captures;
  const c = captures[0],
    req = c?.request,
    q = req?.multiValueQueryString;
  const id = /='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1];
  if (!valid(id)) throw new InvalidEvidence('INVALID_GIS_SELECTOR');
  const expected = query(id);
  if (
    captures.length !== 1 ||
    c.name !== 'parcel' ||
    req.url !== url ||
    req.method !== 'GET' ||
    req.body != null ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) =>
        !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw new InvalidEvidence('INVALID_GIS_REQUEST');
  const key = ctx.input.captures.request_identifier;
  if (key != null && key !== id)
    return ctx.reject('REQUEST_IDENTIFIER_MISMATCH');
  const data = parseEvidence(ctx.readCaptureBytes('parcel').toString());
  // ArcGIS can return an error envelope even when the HTTP request succeeded.
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('GIS_SERVICE_TEMPORARY');
  const { a, site, legal, rings } = parcel(data, id);
  const polygons = rings.map((ring) => {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
      ring.some((v) => !Array.isArray(v) || v.length !== 2)
    )
      throw new InvalidEvidence('INVALID_BOUNDARY');
    const polygon = ring.map(([x, y]) => point(x, y));
    const signed = ring
      .slice(1)
      .reduce((sum, [x, y], i) => sum + (x - ring[i][0]) * (y + ring[i][1]), 0);
    if (signed <= 0) throw new InvalidEvidence('INVALID_RING');
    return polygon;
  });

  const { property, link, entity } = writer(ctx, c);
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A'),
      )
      .join('&');
  const fields = {
    parcel_identifier: a.PARCEL_NO,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  };
  // TOTALACRES is the recorded value. Keep measured GIS_ACRES separate
  // in the capture as it can differ materially from the recorded acreage.
  const size = a.TOTALACRES;
  if (size !== null && (!Number.isFinite(size) || size < 0))
    throw new InvalidEvidence('INVALID_ACREAGE');
  if (size > 0) {
    if (
      Math.round(size * 43560) < 1 ||
      !Number.isSafeInteger(Math.round(size * 43560))
    )
      throw new InvalidEvidence('INVALID_ACREAGE');
  }
  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  trace('PARCEL_NO', 'property', 'parcel_identifier');
  trace('PARCEL_NO', 'parcel', 'parcel_identifier');
  trace('HOUSE_NO', 'normalized_address', 'street_number');
  for (const field of [
    'street_name',
    'street_suffix_type',
    'route_number',
    'street_pre_directional_text',
    'street_post_directional_text',
  ])
    if (site[field]) trace('STREET_NAM', 'normalized_address', field);
  if (site.unit_identifier)
    trace(
      upper(a.UNIT) && upper(a.UNIT) !== 'NULL' ? 'UNIT' : 'STREET_NAM',
      'normalized_address',
      'unit_identifier',
    );
  if (legal) trace('LEGAL_DESC', 'property', 'property_legal_description_text');
  if (size > 0)
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      trace('TOTALACRES', 'lot', field);
  for (const i of polygons.keys())
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: 'geometry_' + i,
      field: 'polygon',
    });
  // A Georgia land lot (LL) is not the platted subdivision lot.
  // The source supplies boundaries, not a situs point.
  const lot =
    /\b(?:(?:LOT|LT)\s*#?|S\/?D\s*#)\s*(\d+[A-Z]?)(?=\s+(?:LL|LD|BLK)\b|$)/i.exec(
      legal,
    );
  const platted =
    lot && !/\bLAND\s+LOT\b|\b(?:LOT|LT)\b.*\b(?:LOT|LT)\b/i.test(legal)
      ? lot[1]
      : null;
  if (platted) trace('LEGAL_DESC', 'location', 'lot');
  await property(
    fields,
    site,
    { lot: platted, block: null, section: null, range: null, township: null },
    'GIS WebTech, Lumpkin County Parcels (2025), LD_2025parcels',
    href,
  );
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.PARCEL_NO }),
  );
  for (const [i, polygon] of polygons.entries())
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', { polygon }, '_' + i),
    );
  if (size > 0) {
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_type:
          size > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
        lot_size_acre: size,
        lot_area_sqft: Math.round(size * 43560),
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
