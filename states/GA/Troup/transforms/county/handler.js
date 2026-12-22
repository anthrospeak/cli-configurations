// Address_Parcels layer 0 is a parcel-keyed situs point, not a boundary.
const url =
  'https://services.arcgis.com/V4Y8xIvXuYJiVZwF/arcgis/rest/services/Address_Parcels/FeatureServer/0/query';
const fields = [
  'Tax_Number',
  'PARCEL_NO',
  'HOUSE_NUM',
  'HOUSE_NO',
  'EXTENSION',
  'STDIRECT',
  'PRE',
  'STREET_NAM',
  'STTYPE',
  'POST',
  'Unit_Number',
  'UNIT_TYPE',
  'TOWN',
  'STATE',
  'ZIP',
  'ZONINGCODE',
  'LEGAL_DESC',
];
const valid = (id) => typeof id === 'string' && /^(?![0 ]+$)\d{4}[A-Z ]\d{6}[A-Z]?$/.test(id);
const query = (id) => ({
  where: ["Tax_Number='" + id + "'"],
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
    a?.Tax_Number === id &&
    a.PARCEL_NO === id &&
    fields.every((k) => Object.hasOwn(a, k)) &&
    Object.keys(a).every((k) => fields.includes(k))
  );
}
// Validate the reported combination only. Never supply a missing place or ZIP.
function supportedPlace(city, zip) {
  const places = {
    HOGANSVILLE: ['30230'],
    LAGRANGE: ['30240', '30241'],
    'WEST POINT': ['31833'],
    'PINE MOUNTAIN': ['31822'],
    FRANKLIN: ['30217'],
  };
  return places[city.trim().toUpperCase()]?.includes(zip) === true;
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Aly Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Trwy Ext Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    TRACE: 'Trce',
    TRAILWAY: 'Trwy',
    POINT: 'Pt',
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
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:GA |US |GEORGIA |STATE )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw new InvalidEvidence('INVALID_SITE_ADDRESS');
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
      /^(?:GA |US |GEORGIA |STATE )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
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
    await link('property_has_address', 'property', await entity('normalized_address', site));
    if (location)
      await link('property_has_location', 'property', await entity('location', location));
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

export async function handler(ctx) {
  const archive = ctx.input?.captures,
    captures = archive?.captures;
  if (!Array.isArray(captures)) return ctx.block('UNSUPPORTED_CAPTURE_FORMAT');
  if (captures.length !== 1 || captures[0]?.name !== 'parcel')
    return ctx.reject('INVALID_CAPTURE_SET');
  const request = captures[0].request,
    q = request?.multiValueQueryString;
  const id = /^Tax_Number='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1];
  if (
    !valid(id) ||
    request.url !== url ||
    request.method !== 'GET' ||
    request.body != null ||
    request.json != null ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
    ) ||
    (archive.request_identifier != null && archive.request_identifier !== id)
  )
    return ctx.reject('INVALID_REQUEST');
  const doc = ctx.input.capture_documents?.parcel;
  if (!doc) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const raw = ctx.readCaptureBytes('parcel').toString();
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_CAPTURE_JSON');
    throw error;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('GIS_SERVICE_TEMPORARY');
  if (!exact(data, id)) return ctx.reject('INVALID_PARCEL');
  const a = data.features[0].attributes;
  if (fields.some((k) => k !== 'HOUSE_NO' && a[k] !== null && typeof a[k] !== 'string'))
    return ctx.reject('INVALID_SITE_FIELD');
  const number = clean(a.HOUSE_NUM),
    pre = clean(a.PRE),
    unit = clean(a.Unit_Number),
    town = clean(a.TOWN),
    zip = clean(a.ZIP);
  if (
    !Number.isSafeInteger(a.HOUSE_NO) ||
    String(a.HOUSE_NO) !== number ||
    clean(a.EXTENSION) ||
    clean(a.STDIRECT) !== pre ||
    (clean(a.UNIT_TYPE) && !unit) ||
    a.STATE !== 'GA' ||
    !supportedPlace(town, zip)
  )
    return ctx.reject('INVALID_OR_CONFLICTING_SITE');
  const legal = (a.LEGAL_DESC ?? '').trim();
  const units = [...legal.matchAll(/\b(?:UNIT|APT|SUITE)\s+#?([A-Z0-9-]+)\b/gi)];
  if (units.length && (units.length !== 1 || clean(units[0][1]) !== unit))
    return ctx.reject('CONFLICTING_SITE_UNITS');
  let site;
  try {
    site = {
      ...address(
        number,
        pre,
        clean(a.STREET_NAM),
        clean(a.STTYPE),
        clean(a.POST),
        unit,
        town,
        zip,
        a.STATE,
      ),
      county_name: 'Troup',
    };
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject(error.code);
    throw error;
  }
  const { x: longitude, y: latitude } = data.features[0].geometry ?? {};
  if (
    data.geometryType !== 'esriGeometryPoint' ||
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 32.86664 ||
    latitude > 33.2247 ||
    longitude < -85.23652 ||
    longitude > -84.86147
  )
    return ctx.reject('INVALID_SITE_POINT');
  const parcel = { parcel_identifier: id };
  const propertyFields = {
    ...parcel,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  };
  if (clean(a.ZONINGCODE)) propertyFields.zoning = clean(a.ZONINGCODE);
  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  trace('Tax_Number', 'property', 'parcel_identifier');
  trace('PARCEL_NO', 'parcel', 'parcel_identifier');
  if (legal) trace('LEGAL_DESC', 'property', 'property_legal_description_text');
  if (propertyFields.zoning) trace('ZONINGCODE', 'property', 'zoning');
  for (const [key, field] of Object.entries({
    HOUSE_NUM: 'street_number',
    PRE: 'street_pre_directional_text',
    STREET_NAM: 'street_name',
    STTYPE: 'street_suffix_type',
    POST: 'street_post_directional_text',
    Unit_Number: 'unit_identifier',
    TOWN: 'city_name',
    STATE: 'state_code',
    ZIP: 'postal_code',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  if (site.route_number) trace('STREET_NAM', 'normalized_address', 'route_number');
  for (const entity of ['geometry', 'location'])
    for (const [key, field] of [
      ['x', 'longitude'],
      ['y', 'latitude'],
    ])
      ctx.map('parcel', ['features', 0, 'geometry', key], { entity, field });
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  const { property, entity, link } = writer(ctx, captures[0]);
  await property(
    propertyFields,
    site,
    { latitude, longitude, lot: null, block: null, section: null, range: null, township: null },
    'Troup County GA GIS address point ' + id,
    href,
  );
  await link('property_has_parcel', 'property', await entity('parcel', parcel));
  await link(
    'normalized_address_has_geometry',
    'normalized_address',
    await entity('geometry', { latitude, longitude }),
  );
}
