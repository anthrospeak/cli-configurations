// Hopkinsville Accela Basemap, Parcels824. Current PARCEL_ID includes internal
// spaces. PARCELID is an older identifier. Only physical address fields qualify.
const url =
  'https://services9.arcgis.com/IQlUcmqslgffs5GD/arcgis/rest/services/Accela_Basemap_WFL1/FeatureServer/384/query';
const fields = ['PARCEL_ID', 'Year', 'Location', 'PHY_CITY', 'PHY_ST', 'PHY_ZIP', 'ASST_VAL'];
const valid = (id) =>
  typeof id === 'string' && /^(?![0 .-]+$)\d{3}-\d{2} \d{2} \d{3}\.\d{2}$/.test(id);
const query = (id) => ({
  f: ['json'],
  where: ["PARCEL_ID='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['false'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
});

function exact(data, id) {
  const feature = data?.features?.[0],
    a = feature?.attributes;
  return (
    valid(id) &&
    !data?.error &&
    !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.fields) &&
    data.fields.length === fields.length &&
    data.fields.every((field, i) => field?.name === fields[i]) &&
    Array.isArray(data.features) &&
    data.features.length === 1 &&
    a?.PARCEL_ID === id &&
    Object.keys(a).length === fields.length &&
    fields.every((key) => Object.hasOwn(a, key)) &&
    Object.keys(feature).every((key) => ['attributes', 'centroid'].includes(key))
  );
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
    /\bP *O +BOX\b/.test(name.replaceAll('.', '')) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:KY |US |KENTUCKY |STATE )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:KY |US |KENTUCKY |STATE )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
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

class InvalidEvidence extends Error {}

export async function handler(ctx) {
  const archive = ctx.input.captures;
  if (
    !Array.isArray(archive?.captures) ||
    archive.captures.length !== 1 ||
    archive.captures[0]?.name !== 'assessment'
  )
    return ctx.reject('EXPECTED_ONE_ASSESSMENT');
  if (!ctx.input.capture_documents?.assessment) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const capture = archive.captures[0],
    request = capture.request;
  const q = request?.multiValueQueryString;
  const id = /^PARCEL_ID='([^']+)'$/.exec(q?.where?.[0])?.[1];
  if (
    !valid(id) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_IDENTIFIER_MISMATCH');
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
    return ctx.reject('INVALID_ASSESSMENT_REQUEST');
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('%20', '+'),
      )
      .join('&');
  if (archive.sourceUrl !== href) return ctx.reject('SOURCE_URL_MISMATCH');
  let data;
  try {
    data = JSON.parse(ctx.readCaptureBytes('assessment').toString());
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_ASSESSMENT_JSON');
    throw error;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('PARCEL_SERVICE_UNAVAILABLE');
  if (!exact(data, id)) return ctx.reject('INVALID_ASSESSMENT_RECORD');
  const { attributes: a, centroid } = data.features[0];
  if (a.ASST_VAL === null) return ctx.skip('NO_ASSESSED_VALUE');
  if (
    !Number.isSafeInteger(a.ASST_VAL) ||
    a.ASST_VAL <= 1 ||
    !Number.isInteger(a.Year) ||
    a.Year < 1800 ||
    a.Year > 2026
  )
    return ctx.reject('INVALID_ASSESSMENT_VALUE_OR_YEAR');
  if (
    !Number.isFinite(centroid?.x) ||
    !Number.isFinite(centroid?.y) ||
    centroid.x < -87.73337 ||
    centroid.x > -87.25937 ||
    centroid.y < 36.6371 ||
    centroid.y > 37.15935
  )
    return ctx.reject('INVALID_PARCEL_CENTROID');
  if (!a.Location || !a.PHY_CITY || !a.PHY_ST || !a.PHY_ZIP) return ctx.skip('MISSING_SITUS');
  if (
    typeof a.Location !== 'string' ||
    /[\r\n]/.test(a.Location) ||
    typeof a.PHY_CITY !== 'string' ||
    clean(a.PHY_CITY) !== 'HOPKINSVILLE' ||
    a.PHY_ST !== 'KY' ||
    a.PHY_ZIP !== '42240'
  )
    return ctx.reject('UNSUPPORTED_SITUS');
  // Keep the recorded directional position. Never move an east suffix to the front.
  const words = clean(a.Location).split(' ');
  const number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  let site;
  try {
    site = address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      '',
      clean(a.PHY_CITY),
      a.PHY_ZIP,
      a.PHY_ST,
    );
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject('INVALID_SITE_ADDRESS');
    throw error;
  }
  site.county_name = 'Christian';
  const trace = (key, entity, field) =>
    ctx.map('assessment', ['features', 0, 'attributes', key], { entity, field });
  trace('PARCEL_ID', 'property', 'parcel_identifier');
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'route_number',
  ])
    if (site[field]) trace('Location', 'normalized_address', field);
  trace('PHY_CITY', 'normalized_address', 'city_name');
  trace('PHY_ST', 'normalized_address', 'state_code');
  trace('PHY_ZIP', 'normalized_address', 'postal_code');
  for (const [axis, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('assessment', ['features', 0, 'centroid', axis], { entity: 'location', field });
  trace('Year', 'tax', 'tax_year');
  trace('ASST_VAL', 'tax', 'property_assessed_value_amount');
  const { property, entity, link } = writer(ctx, capture);
  // This feature represents the cadastral polygon, without any building classification.
  await property(
    { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null },
    site,
    {
      latitude: centroid.y,
      longitude: centroid.x,
      lot: null,
      block: null,
      section: null,
      range: null,
      township: null,
    },
    'Hopkinsville Accela Basemap parcel assessment',
    href,
  );
  await link(
    'property_has_tax',
    'property',
    await entity('tax', {
      tax_year: a.Year,
      property_assessed_value_amount: a.ASST_VAL,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }),
  );
  await link('tax_has_file', 'tax', 'file');
}
