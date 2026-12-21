const url =
  'https://services9.arcgis.com/tX7O9qMhrJRPSGto/arcgis/rest/services/County_Parcels/FeatureServer/1/query';
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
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
function address(number, pre, name, type, post, unit, city, zip, state = 'GA') {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    invalid.test([name, unit, city].join(' ')) ||
    /\b(?:P O BOX|PO BOX|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:GA |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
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
    route_number: null,
  };
}

const valid = (id) => /^[A-Z][A-Z0-9]{7,10}$/.test(id);
const query = (id) => ({
  where: ["Parcel_No='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
function record(data, id) {
  const row = data.features?.[0],
    a = row?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.Parcel_No !== id ||
    a.qPub_Link !==
      'https://qpublic.schneidercorp.com/Application.aspx?App=waltonCountyGA&Layer=Parcels&PageType=Report&KeyValue=' +
        id ||
    (a.no_release != null && a.no_release !== 0)
  )
    throw invalidSourceRecord;
  return a;
}
function site(a) {
  // City, state and owner ZIP are mailing fields. Only the parcel's own ZIP is eligible.
  const zip = clean(a.zip),
    unit = clean(a.unit),
    kind = clean(a.unittype);
  if (
    !Number.isInteger(a.house_no) ||
    a.house_no <= 0 ||
    clean(a.extension) ||
    (kind && (!unit || !/^(?:UNIT|APT|STE|SUITE|#)$/.test(kind))) ||
    (zip && !/^3\d{4}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    ...address(
      String(a.house_no),
      clean(a.stdirect),
      clean(a.street_nam),
      clean(a.sttype),
      clean(a.quad),
      unit,
      null,
      zip,
    ),
    county_name: 'Walton',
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
    if (doc) await link('source_http_request_has_source_document', req, doc);
    await entity('property', fields);
    await link('property_has_address', 'property', await entity('normalized_address', site));
    if (location) await link('property_has_location', 'property', await entity('location', location));
    await link(
      'property_has_file',
      'property',
      await entity('file', { name, original_url, file_format: null }),
    );
  }
  return { property, link, entity };
}

function read(ctx) {
  const [c, ...extra] = ctx.input.captures.captures;
  const q = c?.request?.multiValueQueryString;
  const id = /^Parcel_No='([A-Z0-9]+)'$/.exec(q?.where?.[0])?.[1];
  const expected = query(id);
  if (
    extra.length ||
    c?.name !== 'parcel' ||
    c.request.method !== 'GET' ||
    c.request.url !== url ||
    !id ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(ctx.readCaptureBytes(c.name).toString());
  const a = record(data, id);
  const fields = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: a.legal_desc?.trim() || null,
  };
  if (clean(a.zoningcode)) fields.zoning = a.zoningcode.trim();
  if (clean(a.subd_name)) fields.subdivision = a.subd_name.trim();
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A'))
      .join('&');
  return { a, data, fields, href, id, ...writer(ctx, c) };
}

function boundary(data) {
  const rings = data.features[0].geometry?.rings;
  const ring = rings?.[0];
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    rings?.length !== 1 ||
    !Array.isArray(ring) ||
    ring.length < 4 ||
    ring.some(
      (p) =>
        !Array.isArray(p) ||
        p.length !== 2 ||
        !p.every(Number.isFinite) ||
        p[0] < -84.1 ||
        p[0] > -83.4 ||
        p[1] < 33.5 ||
        p[1] > 34,
    ) ||
    ring[0].join() !== ring.at(-1).join()
  )
    throw invalidSourceRecord;
  // Centroid of the published boundary, not a rooftop point.
  const [u, v] = ring[0];
  let area = 0,
    x = 0,
    y = 0;
  for (let i = 1; i < ring.length; i++) {
    const ax = ring[i - 1][0] - u,
      ay = ring[i - 1][1] - v,
      bx = ring[i][0] - u,
      by = ring[i][1] - v;
    const cross = ax * by - bx * ay;
    area += cross;
    x += (ax + bx) * cross;
    y += (ay + by) * cross;
  }
  if (!area) throw invalidSourceRecord;
  return {
    polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    longitude: u + x / (3 * area),
    latitude: v + y / (3 * area),
  };
}

function person(raw) {
  const words = raw.replace(/\./g, '').split(' ');
  const suffix_name = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[words.at(-1)] || null;
  if (suffix_name) words.pop();
  if (
    words.length < 2 ||
    words.length > 4 ||
    words.some((w) => !/^[A-Z][A-Z'-]*$/.test(w)) ||
    /\b(?:AND|ET|AL|TRUST|TRUSTEES?|ESTATE|LIVING|HEIRS|BANK|CHURCH|PROPERTIES|FAMILY|ASSOCIATION|FOUNDATION|CITY|COUNTY|SCHOOL|AUTHORITY|DEPT|LLC|INC|CORP|COMPANY|CO|HOLDINGS|INVESTMENTS|LP|LLP|JR|SR|III|II|IV)\b/.test(
      words.join(' '),
    )
  )
    return null;
  const [last_name, first_name, ...middle] = words.map((w) =>
    w.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()),
  );
  return {
    last_name,
    first_name,
    middle_name: middle.join(' ') || null,
    suffix_name,
    birth_date: null,
    prefix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  };
}
function mailing(a, lines) {
  const city = clean(a.city),
    state = clean(a.state),
    zip = clean(a.zip_code);
  if (lines.length !== 1 || !city || !state || !zip || !/^\d+ /.test(lines[0])) return null;
  const words = lines[0].split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  try {
    return address(number, pre, words.join(' '), type, post, null, city, zip, state);
  } catch {
    return null;
  }
}
async function owners(a, entity, link) {
  let names = clean(a.lastname);
  if (!names || invalid.test(names) || clean(a.firstname) || clean(a.middle)) return;
  const lines = [a.address1, a.address2, a.address3].map(clean).filter(Boolean);
  // Walton stores surname-first names including continuations in address1.
  if (/ (?:&|AND)$/.test(names) && lines.length > 1 && !/^\d/.test(lines[0]))
    names += ' ' + lines.shift();
  const org = /\b(?:LLC|INC|CORP|LTD|LP|LLP)\.?$/.test(names);
  if (org && /\b(?:LLC|INC|CORP|LTD|LP|LLP)\.? (?:&|AND) /.test(names)) return;
  const type = org ? 'company' : 'person';
  const parties = org
    ? [{ name: names, sunbiz_document_number: null }]
    : names.split(/ (?:AND|&) /).map(person);
  if (!parties.every(Boolean)) return;
  const m = mailing(a, lines);
  if (m) await entity('normalized_address', m, '_mail');
  for (const [i, party] of parties.entries()) {
    const key = await entity(type, party, '_' + i);
    await link(type + '_has_property', key, 'property');
    if (m) await link(type + '_has_mailing_address', key, 'normalized_address_mail');
  }
}
async function mapPreparedRecord(ctx) {
  const { a, data, fields, href, id, property, link, entity } = read(ctx);
  const { polygon, longitude, latitude } = boundary(data);
  const acres = a.totalacres;
  if (
    !Number.isFinite(acres) ||
    acres <= 0 ||
    (a.Deed_Acres > 0 && Math.abs(acres - a.Deed_Acres) > 0.005)
  )
    throw Error('Missing or conflicting parcel acreage');
  const lot = clean(a.subd_name) ? /^#([0-9]+[A-Z]?)\b/.exec(clean(a.legal_desc))?.[1] : null;
  await property(
    fields,
    site(a),
    { lot: lot || null, block: null, section: null, township: null, range: null, longitude, latitude },
    'Monroe GIS Walton parcel ' + id,
    href,
  );
  // The GIS row publishes this report link. No request to qPublic is made.
  await link(
    'property_has_file',
    'property',
    await entity(
      'file',
      { name: 'Walton qPublic report link ' + id, original_url: a.qPub_Link, file_format: null },
      '_report',
    ),
  );
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }));
  await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }));
  await link(
    'property_has_lot',
    'property',
    await entity('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: null,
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
  await owners(a, entity, link);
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
