// Indiana GIS Data Harvest Program, Parcel Boundaries of Indiana 2025.
const url =
  'https://gisdata.in.gov/server/rest/services/Hosted/Parcel_Boundaries_of_Indiana_2025/FeatureServer/0/query';
const fields = [
  'parcel_id',
  'state_parcel_id',
  'county_fips',
  'source_originator',
  'prop_add',
  'prop_city',
  'prop_state',
  'prop_zip',
  'dlgf_prop_address',
  'dlgf_prop_address_city',
  'dlgf_prop_address_state',
  'dlgf_prop_address_zip',
  'dlgf_prop_class_code',
  'latitude',
  'longitude',
];
const valid = (id) => typeof id === 'string' && /^73-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id);
const query = (id) => ({
  where: ["county_fips='18145' AND parcel_id='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});

const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|AND|OR|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Aly Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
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
    (!/[A-Z]/.test(name) && !(pre && post && !type && /^\d{1,4}$/.test(name))) ||
    /\b(?:RD|CT|LN|DR|AVE|ST|WAY|CIR|PL|TRL|ROAD|DRIVE|STREET) +\d/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P\.? O\.? BOX|P\.?O\.? BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /^(?:STREET|ROAD|DRIVE|LANE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(name) ||
    (!type && !(pre && post && /^\d{1,4}$/.test(name)) &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:IN |US |INDIANA )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw new InvalidEvidence('INVALID_SITUS');
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city,
    state_code: state,
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: null,
    route_number: /^(?:IN |US |INDIANA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street);
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line)) throw new InvalidEvidence('AMBIGUOUS_ADDRESS');
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (/^[A-Z]-[A-Z]$|^\d+-\d+$/.test(unit || inline?.[1] || ''))
    throw new InvalidEvidence('POSSIBLE_UNIT_RANGE');
  if (inline && separate && inline[1] !== unit) throw new InvalidEvidence('CONFLICTING_UNITS');
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw new InvalidEvidence('AMBIGUOUS_UNIT');
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  // Rural grid roads can carry two directions, e.g. N 500 WEST.
  const cardinal = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' };
  const grid = /^[NSEW]$/.test(pre) && words.length === 2 && /^\d{1,4}$/.test(words[0]);
  const last = words.at(-1);
  const post = grid && (cardinal[last] || /^[NSEW]$/.test(last))
    ? cardinal[words.pop()] || last
    : direction.test(last) && words.length > 2 ? words.pop() : '';
  if (grid && (!post || 'NS'.includes(pre) === 'NS'.includes(post)))
    throw new InvalidEvidence('INVALID_GRID_ROAD');
  const type = suffix(words.at(-1)) ? words.pop() : '';
  const site = {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Shelby',
  };
  const latitude = a.lat,
    longitude = a.lng;
  // Sanity check against the rounded-out Shelby County extent.
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    throw new InvalidEvidence('INVALID_COORDINATE');
  if (
    !(latitude >= 39.34737 && latitude <= 39.69907 && longitude >= -85.95322 && longitude <= -85.62906)
  )
    throw new InvalidEvidence('INCONSISTENT_COORDINATES');
  return { site, latitude, longitude };
}

class InvalidEvidence extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
class TemporaryFailure extends Error {}

function readJson(ctx, name) {
  const raw = ctx.readCaptureBytes(name).toString();
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new InvalidEvidence('MALFORMED_JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new InvalidEvidence('INVALID_RESPONSE');
  if ([429, 502, 503, 504].includes(data.error?.code)) throw new TemporaryFailure();
  if (data.error) throw new InvalidEvidence('SOURCE_ERROR');
  return data;
}

// Require both property address blocks. Never use ESRI, tax jurisdiction or mailing fields.
function situs(a, street, city, state, zip) {
  const postal = /^(4[67]\d{3})(?:-?(\d{4}))?$/.exec(zip);
  if (
    ![street, city, state, zip].every((v) => typeof v === 'string' && v.trim() && !/[\r\n]/.test(v)) ||
    state !== 'IN' ||
    !postal
  )
    throw new InvalidEvidence('INVALID_PROPERTY_ADDRESS');
  const { site } = siteOf({ street, city, state, zip: postal[1], lat: a.latitude, lng: a.longitude });
  if (postal[2] && postal[2] !== '0000') site.plus_four_postal_code = postal[2];
  return site;
}

function parse(ctx, request) {
  const q = request?.multiValueQueryString;
  const id = /parcel_id='([^']+)'$/.exec(q?.where?.[0])?.[1];
  if (!valid(id)) throw new InvalidEvidence('INVALID_PARCEL_QUERY');
  const expected = query(id);
  if (
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k)) ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw new InvalidEvidence('INVALID_CAPTURE_REQUEST');
  const selector = ctx.input.captures.request_identifier;
  if (selector != null && selector !== id) throw new InvalidEvidence('CONFLICTING_REQUEST_IDENTIFIER');
  const data = readJson(ctx, 'parcel');
  if (
    data.exceededTransferLimit !== false ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw new InvalidEvidence('MISSING_OR_AMBIGUOUS_PARCEL');
  const a = data.features[0]?.attributes;
  if (
    a?.parcel_id !== id ||
    a.state_parcel_id !== id.replace(/[.-]/g, '') ||
    a.county_fips !== '18145' ||
    a.source_originator !== 'Shelby County' ||
    Object.keys(a).some((k) => !fields.includes(k))
  )
    throw new InvalidEvidence('CONFLICTING_PARCEL');
  const site = situs(
    a,
    a.dlgf_prop_address,
    a.dlgf_prop_address_city,
    a.dlgf_prop_address_state,
    a.dlgf_prop_address_zip,
  );
  const county = situs(a, a.prop_add, a.prop_city, a.prop_state, a.prop_zip);
  if (
    Object.keys(site).some((k) => site[k] !== county[k] && k !== 'plus_four_postal_code') ||
    (site.plus_four_postal_code &&
      county.plus_four_postal_code &&
      site.plus_four_postal_code !== county.plus_four_postal_code)
  )
    throw new InvalidEvidence('CONFLICTING_PROPERTY_ADDRESSES');
  const zipSource = site.plus_four_postal_code ? 'dlgf_prop_address_zip' : 'prop_zip';
  site.plus_four_postal_code ??= county.plus_four_postal_code;
  // DLGF residential codes 500–505 and 510–535 (vacant or one to three families).
  // 540–545 combine mobile and manufactured homes and do not imply a unit count.
  const code = a.dlgf_prop_class_code;
  if (typeof code !== 'string' || !/^(?:5[0-3][0-5]|550)$/.test(code))
    throw new InvalidEvidence('UNSUPPORTED_PROPERTY_CLASS');
  const property = {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: 'LandParcel',
    property_usage_type: 'Residential',
  };
  if (code.startsWith('50')) property.build_status = 'VacantLand';
  else if (code === '550') {
    if (!site.unit_identifier) throw new InvalidEvidence('MISSING_CONDO_UNIT');
    property.property_type = 'Condominium';
  } else {
    property.property_type = code.startsWith('51') ? 'SingleFamily' : 'MultipleFamily';
    property.number_of_units = Number(code[1]);
  }
  const rings = data.features[0].geometry?.rings;
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    (data.spatialReference.latestWkid ?? 4326) !== 4326 ||
    !Array.isArray(rings) ||
    rings.length !== 1 ||
    !Array.isArray(rings[0])
  )
    throw new InvalidEvidence('UNSUPPORTED_GEOMETRY');
  const ring = rings[0];
  if (
    ring.length < 4 ||
    ring.some(
      (p) =>
        !Array.isArray(p) ||
        p.length !== 2 ||
        !p.every(Number.isFinite) ||
        p[0] < -85.95322 ||
        p[0] > -85.62906 ||
        p[1] < 39.34737 ||
        p[1] > 39.69907,
    ) ||
    ring[0].join() !== ring.at(-1).join() ||
    new Set(ring.map((p) => p.join())).size < 3
  )
    throw new InvalidEvidence('INVALID_POLYGON');
  const [x, y] = ring[0];
  let area = 0;
  for (let i = 1; i < ring.length; i++)
    area += (ring[i - 1][0] - x) * (ring[i][1] - y) - (ring[i][0] - x) * (ring[i - 1][1] - y);
  if (area >= 0) throw new InvalidEvidence('INVALID_EXTERIOR_RING');
  const polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }));
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  return { property, site, polygon, href, a, zipSource };
}

export async function handler(ctx) {
  const caps = ctx.input?.captures?.captures;
  if (!Array.isArray(caps) || caps.length !== 1 || caps[0]?.name !== 'parcel')
    return ctx.reject('INVALID_CAPTURE_LIST');
  if (!ctx.input.capture_documents) return ctx.block('EMBED_CAPTURES_REQUIRED');
  if (!ctx.input.capture_documents.parcel) return ctx.reject('MISSING_CAPTURE_DOCUMENT');
  let result;
  try {
    result = parse(ctx, caps[0].request);
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject(error.code);
    if (error instanceof TemporaryFailure) return ctx.retry('SOURCE_TEMPORARILY_UNAVAILABLE');
    throw error;
  }
  const { property, site, polygon, href, a, zipSource } = result;
  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  for (const entity of ['property', 'parcel']) trace('parcel_id', entity, 'parcel_identifier');
  for (const key of ['property_type', 'property_usage_type', 'number_of_units', 'build_status'])
    if (property[key] != null) trace('dlgf_prop_class_code', 'property', key);
  for (const key of ['latitude', 'longitude']) trace(key, 'location', key);
  for (const key of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
    'route_number',
  ])
    if (site[key]) trace('dlgf_prop_address', 'normalized_address', key);
  for (const [field, key] of Object.entries({
    city_name: 'dlgf_prop_address_city',
    postal_code: 'dlgf_prop_address_zip',
    state_code: 'dlgf_prop_address_state',
    plus_four_postal_code: zipSource,
    county_name: 'county_fips',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], { entity: 'geometry', field: 'polygon' });
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  const req = 'source_http_request';
  async function entity(type, fields) {
    await ctx.writeJson(type, fields);
    await link(type + '_has_source_http_request', type, req);
    return type;
  }
  await ctx.writeJson(req, caps[0].request);
  await link('source_http_request_has_source_document', req, ctx.input.capture_documents.parcel);
  await entity('property', property);
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.parcel_id }),
  );
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      latitude: a.latitude,
      longitude: a.longitude,
      township: null,
      range: null,
      section: null,
      block: null,
    }),
  );
  await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }));
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Indiana GIS Data Harvest Program, Parcel Boundaries of Indiana 2025, Shelby County',
      original_url: href,
    }),
  );
}
