// Tippecanoe County Assessor Hub. Num is the formatted state parcel number.
// The separate numeric Parcel_ID exceeds JavaScript's safe integer range.
const url =
  'https://services5.arcgis.com/iQpWpOwgM71J6wag/arcgis/rest/services/XSOFT_SALES_POINTS/FeatureServer/0/query';
const fields = [
  'Num',
  'StreetAddress',
  'City',
  'State',
  'Zip',
  'PropertyClassNum',
  'LegalDesc',
  'Lat',
  'Long',
  'YrConst',
  'AssessmentYear',
  'LandValue',
  'ImprovValue',
  'TotalValue',
  'SDFid',
  'Sale_Date',
];
const valid = (id) =>
  typeof id === 'string' && /^79-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id);
const query = (id) => ({
  where: ["Num='" + id + "'"],
  outFields: [fields.join(',')],
  orderByFields: ['Sale_Date ASC,SDFid ASC'],
  returnGeometry: ['false'],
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
    (!/[A-Z]/.test(name) && !(pre && post && /^\d{1,4}$/.test(name))) ||
    /\b(?:RD|CT|LN|DR|AVE|ST|WAY|CIR|PL|TRL|ROAD|DRIVE|STREET) +\d/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P\.? O\.? BOX|P\.?O\.? BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /^(?:STREET|ROAD|DRIVE|LANE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(name) ||
    (!type &&
      !(pre && post && /^\d{1,4}$/.test(name)) &&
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
  const line = clean(a.street);
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line)) throw new InvalidEvidence('AMBIGUOUS_ADDRESS');
  const inline = marker.exec(line);
  const unit = inline?.[1] || '';
  if (/^[A-Z]-[A-Z]$|^\d+-\d+$/.test(unit)) throw new InvalidEvidence('POSSIBLE_UNIT_RANGE');
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) &&
    (words.length > 2 || (pre && words.length === 2 && /^\d{1,4}$/.test(words[0])))
      ? words.pop()
      : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  const site = {
    ...address(number, pre, words.join(' '), type, post, unit, clean(a.city), a.zip, a.state),
    county_name: 'Tippecanoe',
  };
  const latitude = a.lat,
    longitude = a.lng;
  // Sanity check against the rounded-out Tippecanoe County extent.
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    throw new InvalidEvidence('INVALID_COORDINATE');
  if (
    !(
      latitude >= 40.21436 &&
      latitude <= 40.56296 &&
      longitude >= -87.09536 &&
      longitude <= -86.69459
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
  const id = /Num='([^']+)'$/.exec(q?.where?.[0])?.[1];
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

  const data = readJson(ctx, 'assessment');
  if (data.exceededTransferLimit || !Array.isArray(data.features) || !data.features.length)
    throw new InvalidEvidence('MISSING_OR_TRUNCATED_ROWS');
  const rows = data.features.map((f) => f?.attributes);
  if (
    rows.some(
      (a) =>
        !a || Object.keys(a).length !== fields.length || fields.some((k) => !Object.hasOwn(a, k)),
    )
  )
    throw new InvalidEvidence('UNEXPECTED_FIELDS');
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  const a = rows[0];
  // Every disclosure must describe the same property and site. Only the
  // assessment and disclosure fields may vary between observations.
  const common = [
    'Num',
    'StreetAddress',
    'City',
    'State',
    'Zip',
    'PropertyClassNum',
    'LegalDesc',
    'Lat',
    'Long',
    'YrConst',
  ];
  if (a.Num !== id || rows.some((r) => common.some((k) => r[k] !== a[k])))
    throw new InvalidEvidence('CONFLICTING_PARCEL');
  if (
    ![a.StreetAddress, a.City].every(
      (v) => typeof v === 'string' && v.trim() && !/[\r\n]/.test(v),
    ) ||
    a.State !== 'IN' ||
    typeof a.Zip !== 'string' ||
    !/^4[67]\d{3}$/.test(a.Zip)
  )
    throw new InvalidEvidence('INVALID_PROPERTY_ADDRESS');
  const { site, latitude, longitude } = siteOf({
    street: a.StreetAddress,
    city: a.City,
    state: a.State,
    zip: a.Zip,
    lat: a.Lat,
    lng: a.Long,
  });
  const location = {
    latitude,
    longitude,
    block: null,
    lot: null,
    township: null,
    section: null,
    range: null,
  };
  // DLGF residential codes 500–505 and 510–535 (vacant or one to three families).
  // 540–545 combine mobile and manufactured homes and do not imply a unit count.
  if (!Number.isInteger(a.PropertyClassNum)) throw new InvalidEvidence('INVALID_PROPERTY_CLASS');
  const code = String(a.PropertyClassNum);
  if (!/^(?:5[0-3][0-5]|550)$/.test(code)) throw new InvalidEvidence('UNSUPPORTED_PROPERTY_CLASS');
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

  if (a.YrConst != null && a.YrConst !== 0) {
    if (!Number.isInteger(a.YrConst) || a.YrConst < 1000 || a.YrConst > 2026)
      throw new InvalidEvidence('INVALID_BUILD_YEAR');
    property.property_structure_built_year = a.YrConst;
  }
  if (a.LegalDesc != null) {
    if (typeof a.LegalDesc !== 'string' || !a.LegalDesc.trim())
      throw new InvalidEvidence('INVALID_LEGAL_DESCRIPTION');
    property.property_legal_description_text = a.LegalDesc;
    // Preserve the complete text. Extract only one explicit, unambiguous
    // lot or survey reference. Never choose between multiple lots.
    const legal = clean(a.LegalDesc);
    const lot = /\bLOT (\d+[A-Z]?)$/.exec(legal);
    if (lot && (legal.match(/LOTS?\b/g) ?? []).length === 1) location.lot = lot[1];
    const survey = /\bSEC (\d{1,2}) TWP (\d{1,3}[NS]?) R *(\d{1,3}[EW]?)\b/.exec(legal);
    if (
      survey &&
      Number(survey[1]) > 0 &&
      Number(survey[1]) <= 36 &&
      (legal.match(/\bSEC\b/g) ?? []).length === 1
    ) {
      [, location.section, location.township, location.range] = survey;
    }
  }
  const records = new Map();
  // The layer does not prove parcel-level price allocation. Keep all sale
  // dates. Distinct disclosures on one day support the same date-only fact.
  // Data last edited 2026-05-22 UTC. Recheck this bound on a layer refresh.
  const disclosures = new Map();
  for (const [i, r] of rows.entries()) {
    if (r.Sale_Date === null && r.SDFid === null) continue;
    if (
      typeof r.SDFid !== 'string' ||
      !/^C79-\d{4}-\d+$/.test(r.SDFid) ||
      !Number.isSafeInteger(r.Sale_Date) ||
      r.Sale_Date < Date.UTC(1901, 0, 1) ||
      r.Sale_Date >= Date.UTC(2026, 4, 23)
    )
      throw new InvalidEvidence('INVALID_SALE');
    const date = new Date(r.Sale_Date).toISOString().slice(0, 10);
    if (disclosures.has(r.SDFid) && disclosures.get(r.SDFid) !== date)
      throw new InvalidEvidence('CONFLICTING_DISCLOSURE');
    disclosures.set(r.SDFid, date);
    if (!records.has(date))
      records.set(date, {
        value: { ownership_transfer_date: date },
        sources: { ownership_transfer_date: 'Sale_Date' },
        indices: [],
      });
    records.get(date).indices.push(i);
  }
  return {
    property,
    site,
    location,
    href,
    count: rows.length,
    items: [...records.keys()]
      .sort()
      .reverse()
      .map((date) => records.get(date)),
  };
}

export async function handler(ctx) {
  const caps = ctx.input?.captures?.captures;
  if (!Array.isArray(caps) || caps.length !== 1 || caps[0]?.name !== 'assessment')
    return ctx.reject('INVALID_CAPTURE_LIST');
  if (!ctx.input.capture_documents) return ctx.block('EMBED_CAPTURES_REQUIRED');
  if (!ctx.input.capture_documents.assessment) return ctx.reject('MISSING_CAPTURE_DOCUMENT');
  let result;
  try {
    result = parse(ctx, caps[0].request);
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject(error.code);
    if (error instanceof TemporaryFailure) return ctx.retry('SOURCE_TEMPORARILY_UNAVAILABLE');
    throw error;
  }

  const trace = (row, key, entity, field) =>
    ctx.map('assessment', ['features', row, 'attributes', key], { entity, field });
  const { site, href } = result;
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  const req = 'source_http_request';
  async function entity(type, value, key = type) {
    await ctx.writeJson(key, value);
    await link(type + '_has_source_http_request', key, req);
    return key;
  }

  if (!result.items.length) return ctx.skip('NO_RECORDED_SALES');
  const { property, location, items } = result;
  for (let i = 0; i < result.count; i++) {
    for (const [field, key] of Object.entries({
      parcel_identifier: 'Num',
      property_type: 'PropertyClassNum',
      property_usage_type: 'PropertyClassNum',
      number_of_units: 'PropertyClassNum',
      build_status: 'PropertyClassNum',
      property_structure_built_year: 'YrConst',
      property_legal_description_text: 'LegalDesc',
    }))
      if (property[field] != null) trace(i, key, 'property', field);
    trace(i, 'Lat', 'location', 'latitude');
    trace(i, 'Long', 'location', 'longitude');
    for (const key of ['lot', 'section', 'township', 'range'])
      if (location[key] != null) trace(i, 'LegalDesc', 'location', key);

    for (const field of [
      'street_number',
      'street_name',
      'street_pre_directional_text',
      'street_post_directional_text',
      'street_suffix_type',
      'unit_identifier',
      'route_number',
    ])
      if (site[field]) trace(i, 'StreetAddress', 'normalized_address', field);
    trace(i, 'City', 'normalized_address', 'city_name');

    trace(i, 'Zip', 'normalized_address', 'postal_code');
    trace(i, 'State', 'normalized_address', 'state_code');
    trace(i, 'Num', 'normalized_address', 'county_name');
  }
  for (const [index, item] of items.entries()) {
    for (const row of item.indices)
      for (const [field, key] of Object.entries(item.sources))
        trace(row, key, 'sales_history_' + index, field);
  }

  await ctx.writeJson(req, caps[0].request);
  await link(
    'source_http_request_has_source_document',
    req,
    ctx.input.capture_documents.assessment,
  );

  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link('property_has_location', 'property', await entity('location', location));
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Tippecanoe County Assessor XSOFT sales points, May 2026 snapshot',
      original_url: href,
    }),
  );
  for (const [index, item] of items.entries()) {
    const key = await entity('sales_history', item.value, 'sales_history_' + index);
    // Both edges are singular. Link the latest date directly and keep
    // every earlier date linked to the same embedded parcel request.
    if (index === 0) {
      await link('property_has_sales_history', 'property', key);
      await link('sales_history_has_file', key, 'file');
    }
  }
}
