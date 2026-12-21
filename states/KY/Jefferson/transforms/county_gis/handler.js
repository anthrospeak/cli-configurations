// Jefferson County KY Address Points, LOJIC / MetroSafe.
const url =
  'https://gis.lojic.org/maps/rest/services/LojicSolutions/OpenDataAddresses/MapServer/0/query';
const valid = (id) =>
  typeof id === 'string' && /^(?!0{12}$)\d{3}[A-Z0-9]{9}$/.test(id);
const query = (id) => ({
  f: ['json'],
  where: ["PARCELID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
});
function select(data, id) {
  const a = data.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !a ||
    a.PARCELID !== id ||
    a.STATE !== 'KY' ||
    a.COUNTY !== 'Jefferson' ||
    !Number.isSafeInteger(a.HOUSENO) ||
    a.HOUSENO <= 0 ||
    !Number.isSafeInteger(a.OBJECTID) ||
    !Number.isFinite(a.LATITUDE) ||
    !Number.isFinite(a.LONGITUDE) ||
    a.LATITUDE < 37.98 ||
    a.LATITUDE > 38.41 ||
    a.LONGITUDE < -85.98 ||
    a.LONGITUDE > -85.39 ||
    !/^(?:402\d\d|400(?:14|23|25|27|41|59)|401(?:18|77))$/.test(a.ZIPCODE)
  )
    throw invalidSourceRecord;
  const text = (k) => {
    if (typeof a[k] !== 'string') throw Error('Missing address column ' + k);
    return a[k].trim().replace(/\s+/g, ' ').toUpperCase();
  };
  const apt = text('APT'),
    pre = text('DIR'),
    name = text('STRNAME'),
    type = text('TYPE'),
    post = text('AVSUFDIR');
  const join = (...parts) => parts.filter(Boolean).join(' ');
  if (
    !name ||
    !type ||
    !text('SIFCODE') ||
    text('HAFHOUSE') ||
    text('AVPRETYPE') ||
    text('AVSTNAME') !== name ||
    text('AVSTTYPE') !== type ||
    text('AVDIR') !== pre ||
    text('ADDRESS') !== join(text('SIFCODE'), a.HOUSENO, apt) ||
    text('FULL_ADDRESS') !== join(a.HOUSENO, apt, pre, name, type, post)
  )
    throw invalidSourceRecord;
  return { a, apt, pre, name, type, post, municipality: text('MUNI_NAME') };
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
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Plz Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    PKY: 'Pkwy',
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
function address(number, pre, name, type, post, unit, city, zip, state = 'KY') {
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
    (!type && !/^(?:KY |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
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
      /^(?:KY |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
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

async function mapPreparedRecord(ctx) {
  const [c, ...extra] = ctx.input.captures.captures;
  const q = c?.request?.multiValueQueryString;
  const id = /^PARCELID='([A-Z0-9]+)'$/.exec(q?.where?.[0])?.[1];
  const expected = query(id);
  if (
    !id ||
    extra.length ||
    c.name !== 'point' ||
    c.request.method !== 'GET' ||
    c.request.url !== url ||
    c.request.body != null ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw invalidSourceRecord;
  const { a, apt, pre, name, type, post, municipality } = select(
    JSON.parse(ctx.readCaptureBytes(c.name).toString()),
    id,
  );
  const site = address(
    String(a.HOUSENO),
    pre,
    name,
    type,
    post,
    apt,
    '',
    a.ZIPCODE,
    a.STATE,
  );
  // Metadata calls MUNI_NAME the municipality. No postal city is printed.
  if (
    municipality &&
    (invalid.test(municipality) || !/^[A-Z][A-Z '-]+$/.test(municipality))
  )
    throw Error('Invalid municipality');
  site.municipality_name = municipality || null;
  site.county_name = a.COUNTY;
  const fields = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const zoning = clean(a.ZONING_CODE);
  if (zoning && !invalid.test(zoning)) fields.zoning = zoning;
  const { property, entity, link } = writer(ctx, c);
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0]).replaceAll('*', '%2A').replace(/'/g, '%27'),
      )
      .join('&');
  await property(
    fields,
    site,
    {
      latitude: a.LATITUDE,
      longitude: a.LONGITUDE,
      block: null,
      lot: null,
      section: null,
      township: null,
      range: null,
    },
    'LOJIC Jefferson County KY Address Points',
    href,
  );
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: id }),
  );
  await link(
    'normalized_address_has_geometry',
    'normalized_address',
    await entity('geometry', { latitude: a.LATITUDE, longitude: a.LONGITUDE }),
  );
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
