// City of Dalton, GA, Parcels layer. The city, state and ZIP fields are
// grouped with mailing data. Use only the structured situs components.
const url =
  'https://services7.arcgis.com/POtw9JZ8E63Yf33x/arcgis/rest/services/City_of_Dalton_WFL1/FeatureServer/7/query';
const fields = [
  'PARCEL_FUL', 'house_no', 'extension', 'stdirect', 'street_nam',
  'sttype', 'unit', 'totalacres', 'legal_desc', 'Zoning',
];
const valid = (id) =>
  typeof id === 'string' && /^(?!00-000-00-000$)\d{2}-\d{3}-\d{2}-\d{3}$/.test(id);
const query = (id) => ({
  where: ["PARCEL_FUL='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    valid(id) &&
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.PARCEL_FUL === id &&
    data.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    fields.every((k) => Object.hasOwn(a, k)) &&
    Object.keys(a).every((k) => fields.includes(k))
  );
}
const text = (x) => (x ?? '').trim();
function address(a) {
  for (const key of ['extension', 'stdirect', 'street_nam', 'sttype', 'unit', 'legal_desc', 'Zoning'])
    if (a[key] != null && typeof a[key] !== 'string') return null;
  const name = text(a.street_nam).toUpperCase().replace(/ +/g, ' ');
  const suffix = text(a.sttype).toUpperCase(),
    pre = text(a.stdirect);
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pkwy Pl Rd Run St Ter Trl Way Sq Trce Byp Ext Aly Pt Path Pass'.split(
      ' ',
    );
  const type =
    types.find((s) => s.toUpperCase() === suffix) ||
    (suffix === 'LANE' ? 'Ln' : suffix === 'ROAD' ? 'Rd' : null);
  const unit = text(a.unit).toUpperCase();
  const bad =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|UNADDRESSED|UNAVAILABLE|NOT AVAILABLE|NOT ASSIGNED|NO NAME|NO STREET|NO SITE|NO ADDRESS|NOT PROVIDED|TBD|TBA|T B D|VACANT|MULTIPLE|VARIOUS|NONE|NULL|N A|NA|PENDING|TEST|MISSING|REDACTED|X+|UNDEFINED|UNDETERMINED|UNIT|APT|STE|LOT|SUITE|BLDG|PO BOX|P O BOX|PARCEL|NONAME|ADDRESS)\b/;
  if (
    !Number.isInteger(a.house_no) ||
    a.house_no < 1 ||
    a.house_no >= 99999 ||
    text(a.extension) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^\d+\s/.test(name) ||
    bad.test(name.replaceAll('.', '')) ||
    /\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(name) ||
    (!type && (suffix || !/^(?:GA |US )?(?:HIGHWAY|HWY|ROUTE) \d+[A-Z]?$/.test(name))) ||
    (pre && !/^(N|NE|E|SE|S|SW|W|NW)$/.test(pre)) ||
    (unit && (bad.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^0+$/.test(unit)))
  )
    return null;
  const units = [...text(a.legal_desc).matchAll(/\b(?:UNIT|APT|SUITE)(?:\s+#?|#|(?=\d))([A-Z0-9-]+)\b/gi)];
  if (units.length && (units.length !== 1 || units[0][1].toUpperCase() !== unit)) return null;
  return {
    street_number: String(a.house_no),
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Whitfield',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: /^(?:GA |US )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

// Rounded out to include the Whitfield county TIGERweb extent.
function point(longitude, latitude) {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 34.61571 ||
    latitude > 34.98825 ||
    longitude < -85.16886 ||
    longitude > -84.81047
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
  const id = /='([0-9-]+)'$/.exec(q?.where?.[0])?.[1];
  if (!valid(id)) throw new InvalidEvidence('INVALID_GIS_SELECTOR');
  const expected = query(id);
  if (
    captures.length !== 1 ||
    c.name !== 'parcel' ||
    req.url !== url ||
    req.method !== 'GET' ||
    req.body != null ||
    req.json != null ||
    Object.keys(req.headers ?? {}).length ||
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
  if (!exact(data, id)) return ctx.reject('INVALID_PARCEL_RECORD');
  const a = data.features[0].attributes;
  const site = address(a);
  if (!site) return ctx.reject('INVALID_SITE_ADDRESS');
  const description = text(a.legal_desc);
  const legal = /^(?:N\/?A|NONE|NULL|UNKNOWN)$/i.test(description) ? '' : description;
  const rings = data.features[0].geometry?.rings;
  if (!Array.isArray(rings) || !rings.length)
    return ctx.reject('MISSING_BOUNDARY');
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
    parcel_identifier: a.PARCEL_FUL,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  };
  if (ctx.input.captures.sourceUrl !== href) return ctx.reject('INVALID_GIS_SOURCE');
  const zoning = text(a.Zoning);
  if (zoning && !/^(?:N\/?A|NONE|UNASSIGNED|NULL|UNKNOWN)$/i.test(zoning))
    fields.zoning = zoning;
  const size = a.totalacres;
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
  trace('PARCEL_FUL', 'property', 'parcel_identifier');
  trace('PARCEL_FUL', 'parcel', 'parcel_identifier');
  trace('house_no', 'normalized_address', 'street_number');
  for (const [key, field] of [
    ['street_nam', 'street_name'],
    ['street_nam', 'route_number'],
    ['sttype', 'street_suffix_type'],
    ['stdirect', 'street_pre_directional_text'],
    ['unit', 'unit_identifier'],
  ])
    if (site[field]) trace(key, 'normalized_address', field);
  if (fields.zoning) trace('Zoning', 'property', 'zoning');
  if (legal) trace('legal_desc', 'property', 'property_legal_description_text');
  if (size > 0)
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      trace('totalacres', 'lot', field);
  for (const i of polygons.keys())
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: 'geometry_' + i,
      field: 'polygon',
    });
  // Only a single leading subdivision lot, never a land lot or partial lot.
  const lot = /^(?:LOT|LT|L)\s*#?\s*(\d+[A-Z]?)(?:\s|$)/i.exec(legal);
  const platted = lot && !/\b(?:PT|PART|AND)\b|[&,/]|\s(?:L|LT|LOT)\s*\d/i.test(legal)
    ? lot[1]
    : null;
  if (platted) trace('legal_desc', 'location', 'lot');
  await property(
    fields,
    site,
    { lot: platted, block: null, section: null, range: null, township: null },
    'City of Dalton GA, Whitfield Parcels, layer 7',
    href,
  );
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.PARCEL_FUL }),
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
