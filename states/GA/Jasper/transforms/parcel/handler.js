// Georgia Association of Regional Commissions, Jasper County Future Land Use
// Categories. The working map's separate spatial join can mix parcel numbers.
const url =
  'https://services1.arcgis.com/Ug5xGQbHsD8zuZzM/arcgis/rest/services/JasperCo_FDM_Online_2023_Working_WFL1/FeatureServer/5/query';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)(?:\d{3}|[A-Z]\d{2})[A-Z]?\d{3}[A-Z]?(?:\d{2,4})?[A-Z]?$/.test(
    id,
  );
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
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const pre = direction.test(words[0]) ? words.shift() : null;
  const type = suffixes.find((s) => upper(s) === words.at(-1));
  if (type) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !type ||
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
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Jasper',
  };
}

function query(id) {
  // Parcel numbers use a map prefix padded to seven characters.
  const pin = id.replace(/^([A-Z0-9]{3}[A-Z]?)/, (map) => map.padEnd(7, ' '));
  return {
    where: ["PARCEL_NO='" + pin + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    resultRecordCount: ['2'],
    f: ['json'],
  };
}
// Quote bare ID tokens before parsing. Skip whole strings so embedded text
// cannot masquerade as a key, and leave the original capture untouched.
function preserveIds(raw) {
  return raw.replace(
    /("(?:OBJECTID)"\s*:\s*)([1-9]\d*)(?=\s*[,}])|"(?:[^"\\]|\\.)*"/g,
    (token, key, digits) => (key ? key + '"' + digits + '"' : token),
  );
}
const positiveId = (id) => typeof id === 'string' && /^0*[1-9]\d*$/.test(id);

function parcel(data, id) {
  const feature = data?.features?.[0],
    a = feature?.attributes;
  if (
    !valid(id) ||
    !data ||
    data.error ||
    data.exceededTransferLimit ||
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    typeof a?.PARCEL_NO !== 'string' ||
    query(id).where[0] !== "PARCEL_NO='" + a.PARCEL_NO + "'" ||
    !positiveId(a.OBJECTID) ||
    typeof a.HOUSE_NO !== 'string' ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(a.HOUSE_NO.trim()) ||
    typeof a.STREET_NAM !== 'string' ||
    !text(a.STREET_NAM) ||
    /^\d+\s/.test(text(a.STREET_NAM)) ||
    (a.LEGAL_DESC != null && typeof a.LEGAL_DESC !== 'string')
  )
    throw new InvalidEvidence('INVALID_PARCEL_RECORD');
  const site = address(a.HOUSE_NO + ' ' + a.STREET_NAM);
  const legal = text(a.LEGAL_DESC);
  const units = [
    ...upper(legal).matchAll(/\b(?:UNIT|APT|SUITE)\s+#?([A-Z0-9-]+)\b/g),
  ];
  if (
    units.length &&
    (units.length !== 1 || units[0][1] !== site.unit_identifier)
  )
    throw new InvalidEvidence('CONFLICTING_SITE_UNITS');
  if (!Array.isArray(feature.geometry?.rings) || !feature.geometry.rings.length)
    throw new InvalidEvidence('MISSING_BOUNDARY');
  return { a, site, legal, rings: feature.geometry.rings };
}
function point(longitude, latitude) {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 33.13181 ||
    latitude > 33.52622 ||
    longitude < -83.86337 ||
    longitude > -83.53373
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
    if (location)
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
  const id = /='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1]?.replace(/ /g, '');
  if (!valid(id)) throw new InvalidEvidence('INVALID_GIS_SELECTOR');
  const expected = query(id);
  if (
    !valid(id) ||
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
  const data = parseEvidence(
    preserveIds(ctx.readCaptureBytes('parcel').toString()),
  );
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
  if (a.YR_BUILT != null && a.YR_BUILT !== 0) {
    if (!Number.isInteger(a.YR_BUILT) || a.YR_BUILT < 1600 || a.YR_BUILT > 2026)
      throw new InvalidEvidence('INVALID_CONSTRUCTION_YEAR');
    fields.property_structure_built_year = a.YR_BUILT;
  }
  if (a.HEATEDAREA != null && a.HEATEDAREA !== 0) {
    if (!Number.isSafeInteger(a.HEATEDAREA) || a.HEATEDAREA < 10)
      throw new InvalidEvidence('INVALID_HEATED_AREA');
    fields.area_under_air = String(a.HEATEDAREA);
  }
  const lots = [...legal.matchAll(/\b(?:LT|LOT)\s*(\d+[A-Z]?)\b/gi)];
  const lot =
    lots.length === 1 && !/\b(?:LL|LAND LOT)\b/i.test(legal)
      ? lots[0][1]
      : null;
  // Prefer the listed acreage. A zero is unusable for a nonempty parcel
  // polygon, so retain the service's measured acreage when available.
  const acres = text(a.TOTALACRES);
  if (acres && !/^\d+(?:\.\d+)?$/.test(acres))
    throw new InvalidEvidence('INVALID_ACREAGE');
  const size = Number(acres) || a.GIS_ACRES;
  if (size != null && (!Number.isFinite(size) || size < 0))
    throw new InvalidEvidence('INVALID_GIS_ACREAGE');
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
    'unit_identifier',
    'street_pre_directional_text',
    'street_post_directional_text',
  ])
    if (site[field]) trace('STREET_NAM', 'normalized_address', field);
  if (legal) trace('LEGAL_DESC', 'property', 'property_legal_description_text');
  if (lot) trace('LEGAL_DESC', 'location', 'lot');
  if (a.YR_BUILT)
    trace('YR_BUILT', 'property', 'property_structure_built_year');
  if (a.HEATEDAREA) trace('HEATEDAREA', 'property', 'area_under_air');
  if (size > 0)
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      trace(Number(acres) ? 'TOTALACRES' : 'GIS_ACRES', 'lot', field);
  for (const i of polygons.keys())
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: 'geometry_' + i,
      field: 'polygon',
    });
  await property(
    fields,
    site,
    { lot, block: null, township: null, section: null, range: null },
    'Georgia Association of Regional Commissions, Jasper County Future Land Use Categories',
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
