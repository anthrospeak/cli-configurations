// Porter County GIS, Property Parcel. Only property and assessment columns.
const url =
  'https://services6.arcgis.com/TQ2Al5QIvv4tMBL7/arcgis/rest/services/Property_Parcel/FeatureServer/0/query';
const fields = [
  'PIN',
  'FormatPIN',
  'PropAdres1',
  'PropAdres2',
  'PropCity',
  'PropState',
  'PropZIP',
  'PropClass',
  'Acreage',
  'Legal',
  'LandAsmt',
  'ImprovAsmt',
];
const valid = (id) =>
  typeof id === 'string' && /^64-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id);
const query = (id) => ({
  where: ["FormatPIN='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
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
  // Grid road addresses keep both compass directions and the numeric road name.
  const grid =
    !type &&
    /^\d{1,4}$/.test(name) &&
    ((/^[EW]$/.test(pre) && /^[NS]$/.test(post)) || (/^[NS]$/.test(pre) && /^[EW]$/.test(post)));
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (!grid && !/[A-Z]/.test(name)) ||
    /\b(?:RD|CT|LN|DR|AVE|ST|WAY|CIR|PL|TRL|ROAD|DRIVE|STREET) +\d/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P\.? O\.? BOX|P\.?O\.? BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /^(?:STREET|ROAD|DRIVE|LANE|BLOCK|LOT|RURAL|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(name) ||
    (!type &&
      !grid &&
      !/^[A-Z][A-Z'-]{2,}$/.test(name) &&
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
    route_number:
      /^(?:IN |US |INDIANA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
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
  const post = direction.test(words.at(-1)) && words.length >= 2 ? words.pop() : '';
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
    county_name: 'Porter',
  };
  const latitude = a.lat,
    longitude = a.lng;
  // Sanity check against the rounded-out Porter County extent.
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    throw new InvalidEvidence('INVALID_COORDINATE');
  if (
    !(
      latitude >= 41.21964 &&
      latitude <= 41.76137 &&
      longitude >= -87.22294 &&
      longitude <= -86.92935
    )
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

function parse(ctx, request) {
  const q = request?.multiValueQueryString;
  const id = /FormatPIN='([^']+)'$/.exec(q?.where?.[0])?.[1];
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
  if (selector != null && selector !== id)
    throw new InvalidEvidence('CONFLICTING_REQUEST_IDENTIFIER');
  const data = readJson(ctx, 'parcel');
  if (
    (data.exceededTransferLimit !== undefined && data.exceededTransferLimit !== false) ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw new InvalidEvidence('MISSING_OR_AMBIGUOUS_PARCEL');
  const feature = data.features[0];
  const a = feature?.attributes;
  if (
    a?.FormatPIN !== id ||
    a.PIN !== id.replace(/[.-]/g, '') ||
    Object.keys(a).length !== fields.length ||
    fields.some((k) => !Object.hasOwn(a, k)) ||
    !Array.isArray(data.fields) ||
    data.fields.length !== fields.length ||
    fields.some((k) => !data.fields.some((f) => f?.name === k))
  )
    throw new InvalidEvidence('CONFLICTING_PARCEL');
  const postal = typeof a.PropZIP === 'string' && /^(46[34]\d{2})(?:-?(\d{4}))?$/.exec(a.PropZIP);
  if (
    !postal ||
    a.PropState !== 'IN' ||
    ![a.PropAdres1, a.PropCity].every(
      (v) => typeof v === 'string' && v.trim() && !/[\r\n]/.test(v),
    ) ||
    (a.PropAdres2 != null && (typeof a.PropAdres2 !== 'string' || /[\r\n]/.test(a.PropAdres2)))
  )
    throw new InvalidEvidence('INVALID_PROPERTY_ADDRESS');
  const unit = clean(a.PropAdres2);
  if (unit && !/^(?:UNIT |SUITE |STE |APT |# ?)[A-Z0-9-]+$/.test(unit))
    throw new InvalidEvidence('AMBIGUOUS_SECOND_LINE');
  const { site, latitude, longitude } = siteOf({
    street: a.PropAdres1,
    unit,
    city: a.PropCity,
    state: a.PropState,
    zip: postal[1],
    lat: feature.centroid?.y,
    lng: feature.centroid?.x,
  });
  if (postal[2] && postal[2] !== '0000') site.plus_four_postal_code = postal[2];
  if (a.Legal !== null && typeof a.Legal !== 'string') throw new InvalidEvidence('INVALID_LEGAL');
  // DLGF residential codes 500–505 and 510–535 (vacant or one to three families).
  // 540–545 combine mobile and manufactured homes and do not imply a unit count.
  const code = a.PropClass;
  if (typeof code !== 'string' || !/^(?:5[0-3][0-5]|550)$/.test(code))
    throw new InvalidEvidence('UNSUPPORTED_PROPERTY_CLASS');
  const property = {
    parcel_identifier: id,
    property_legal_description_text: a.Legal?.trim() || null,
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
  // The service does not identify an assessment year, bill, or payment period.
  for (const value of [a.LandAsmt, a.ImprovAsmt])
    if (value !== null && (!Number.isSafeInteger(value) || value < 0))
      throw new InvalidEvidence('INVALID_ASSESSMENT');
  if (property.build_status === 'VacantLand' && a.ImprovAsmt > 0)
    throw new InvalidEvidence('CONFLICTING_IMPROVEMENT');
  const tax =
    a.LandAsmt === null && a.ImprovAsmt === null
      ? null
      : {
          tax_year: null,
          property_land_amount: a.LandAsmt,
          property_building_amount: a.ImprovAsmt,
          monthly_tax_amount: null,
          period_start_date: null,
          period_end_date: null,
        };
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
        p[0] < -87.22294 ||
        p[0] > -86.92935 ||
        p[1] < 41.21964 ||
        p[1] > 41.76137,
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
  if (
    ring.every((p) => p[0] < longitude) ||
    ring.every((p) => p[0] > longitude) ||
    ring.every((p) => p[1] < latitude) ||
    ring.every((p) => p[1] > latitude)
  )
    throw new InvalidEvidence('CENTROID_OUTSIDE_EXTENT');
  if (a.Acreage !== null && (!Number.isFinite(a.Acreage) || a.Acreage < 0))
    throw new InvalidEvidence('INVALID_ACREAGE');
  const polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }));
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  return { property, site, latitude, longitude, tax, href, a, polygon };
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
  const { property, site, latitude, longitude, tax, href, a, polygon } = result;
  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  for (const entity of ['property', 'parcel']) trace('FormatPIN', entity, 'parcel_identifier');
  for (const key of ['property_type', 'property_usage_type', 'number_of_units', 'build_status'])
    if (property[key] != null) trace('PropClass', 'property', key);
  if (property.property_legal_description_text)
    trace('Legal', 'property', 'property_legal_description_text');
  for (const [field, axis] of [
    ['latitude', 'y'],
    ['longitude', 'x'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', axis], { entity: 'location', field });
  for (const key of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
    'route_number',
  ])
    if (site[key])
      trace(
        key === 'unit_identifier' && clean(a.PropAdres2) ? 'PropAdres2' : 'PropAdres1',
        'normalized_address',
        key,
      );
  for (const [field, key] of Object.entries({
    city_name: 'PropCity',
    postal_code: 'PropZIP',
    state_code: 'PropState',
    plus_four_postal_code: 'PropZIP',
    county_name: 'FormatPIN',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  if (a.Acreage > 0) trace('Acreage', 'lot', 'lot_size_acre');
  ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], {
    entity: 'geometry',
    field: 'polygon',
  });
  if (tax?.property_land_amount != null) trace('LandAsmt', 'tax', 'property_land_amount');
  if (tax?.property_building_amount != null) trace('ImprovAsmt', 'tax', 'property_building_amount');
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
    await entity('parcel', { parcel_identifier: a.FormatPIN }),
  );
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      latitude,
      longitude,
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
      name: 'Porter County GIS, Property Parcel',
      original_url: href,
    }),
  );
  if (a.Acreage > 0) {
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_size_acre: a.Acreage,
        lot_type: null,
        lot_length_feet: null,
        lot_width_feet: null,
        lot_area_sqft: null,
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
  if (tax) await link('property_has_tax', 'property', await entity('tax', tax));
}
