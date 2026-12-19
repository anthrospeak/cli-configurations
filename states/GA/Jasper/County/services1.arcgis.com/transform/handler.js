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
    throw Error('Missing or ambiguous Jasper property address');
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
function parcel(data, id) {
  const feature = data.features?.[0],
    a = feature?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    typeof a?.PARCEL_NO !== 'string' ||
    query(id).where[0] !== "PARCEL_NO='" + a.PARCEL_NO + "'" ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID < 1 ||
    typeof a.HOUSE_NO !== 'string' ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(a.HOUSE_NO.trim()) ||
    typeof a.STREET_NAM !== 'string' ||
    !text(a.STREET_NAM) ||
    /^\d+\s/.test(text(a.STREET_NAM)) ||
    (a.LEGAL_DESC != null && typeof a.LEGAL_DESC !== 'string')
  )
    throw Error('Missing or conflicting Jasper parcel');
  const site = address(a.HOUSE_NO + ' ' + a.STREET_NAM);
  const legal = text(a.LEGAL_DESC);
  const units = [
    ...upper(legal).matchAll(/\b(?:UNIT|APT|SUITE)\s+#?([A-Z0-9-]+)\b/g),
  ];
  if (
    units.length &&
    (units.length !== 1 || units[0][1] !== site.unit_identifier)
  )
    throw Error('Ambiguous site unit');
  if (!Array.isArray(feature.geometry?.rings) || !feature.geometry.rings.length)
    throw Error('No parcel boundary');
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
    throw Error('Invalid Jasper parcel coordinate');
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
    if (!doc) throw Error('Missing embedded record');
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

export async function handler(ctx) {
  const captures = ctx.input.captures.captures;
  const c = captures[0],
    req = c?.request,
    q = req?.multiValueQueryString;
  const id = /='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1]?.replace(/ /g, '');
  if (!valid(id)) throw Error('Unexpected Jasper GIS selector');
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
    throw Error('Unexpected parcel request');
  const { a, site, legal, rings } = parcel(
    JSON.parse(ctx.readCaptureBytes('parcel').toString()),
    id,
  );
  const polygons = rings.map((ring) => {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
      ring.some((v) => !Array.isArray(v) || v.length !== 2)
    )
      throw Error('Invalid parcel boundary');
    const polygon = ring.map(([x, y]) => point(x, y));
    const signed = ring
      .slice(1)
      .reduce((sum, [x, y], i) => sum + (x - ring[i][0]) * (y + ring[i][1]), 0);
    if (signed <= 0) throw Error('Interior or degenerate ring');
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
      throw Error('Invalid year built');
    fields.property_structure_built_year = a.YR_BUILT;
  }
  if (a.HEATEDAREA != null && a.HEATEDAREA !== 0) {
    if (!Number.isSafeInteger(a.HEATEDAREA) || a.HEATEDAREA < 10)
      throw Error('Invalid heated area');
    fields.area_under_air = String(a.HEATEDAREA);
  }
  const lots = [...legal.matchAll(/\b(?:LT|LOT)\s*(\d+[A-Z]?)\b/gi)];
  const lot =
    lots.length === 1 && !/\b(?:LL|LAND LOT)\b/i.test(legal)
      ? lots[0][1]
      : null;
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
  // Prefer the listed acreage. A zero is unusable for a nonempty parcel
  // polygon, so retain the service's measured acreage when available.
  const acres = text(a.TOTALACRES);
  if (acres && !/^\d+(?:\.\d+)?$/.test(acres)) throw Error('Invalid acreage');
  const size = Number(acres) || a.GIS_ACRES;
  if (size != null && (!Number.isFinite(size) || size < 0))
    throw Error('Invalid GIS acreage');
  if (size > 0) {
    if (
      Math.round(size * 43560) < 1 ||
      !Number.isSafeInteger(Math.round(size * 43560))
    )
      throw Error('Invalid acreage');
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
