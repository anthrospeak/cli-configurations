const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const pin = (value) =>
  typeof value === 'string' && /^[1-9]\d{8}[A-Z0-9 ]{6}\d{7}$/.test(value);
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(raw, town = '') {
  const line = clean(raw).toUpperCase();
  const city = clean(town).toUpperCase();
  const bad =
    /\b(?:UNASSIGNED|UNNAMED|UNADDRESSED|UNKNOWN|UNAVAILABLE|NONE|NULL|TBD|UNDEFINED|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|NO STREET|MULTIPLE|VARIOUS|PENDING|VACANT|TEST|PO BOX|P O BOX|N A|NA|UNK|REDACTED|X+)\b/;
  check(
    !bad.test((line + ' ' + city).replaceAll('.', '')) &&
      (!city || /^[A-Z][A-Z '-]+$/.test(city)),
    'Invalid situs',
  );
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = line.match(marker)?.[1] || null;
  const parts = line.replace(marker, '').split(' ');
  const number = parts.shift();
  const direction = (x) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[x] ||
    (/^(?:N|S|E|W|NE|SE|NW|SW)$/.test(x) ? x : null);
  const post = parts.length > 1 ? direction(parts.at(-1)) : null;
  if (post) parts.pop();
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pass Pkwy Pl Pt Rd Rdg Run St Ter Trce Trl Way Xing'.split(
      ' ',
    );
  const last = parts.at(-1);
  const suffix =
    parts.length > 1 &&
    (types.find((t) => t.toUpperCase() === last) ||
      {
        ROAD: 'Rd',
        DRIVE: 'Dr',
        LANE: 'Ln',
        COVE: 'Cv',
        STREET: 'St',
        COURT: 'Ct',
        CIRCLE: 'Cir',
        AVENUE: 'Ave',
      }[last]);
  if (suffix) parts.pop();
  const pre = parts.length > 1 ? direction(parts[0]) : null;
  if (pre) parts.shift();
  const name = parts.join(' ');
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^9{5}/.test(number) &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:LOT|UNIT|APT|STE|SUITE|BLDG|TRLR|BOX|PARCEL|N|S|E|W|NW|NE|SW|SE)\b/.test(
        name,
      ) &&
      !/^(?:0+|UNIT|APT|SUITE|STE)$/.test(unit) &&
      (!/ \d+[A-Z]?$/.test(name) ||
        /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) \d+[A-Z]?$/.test(name)),
    'Missing or ambiguous property street/unit',
  );
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: city || null,
    county_name: 'DeSoto',
    state_code: 'MS',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number:
      /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}
const url =
  'https://services6.arcgis.com/4Zxj9BGpFPVGgwpo/arcgis/rest/services/Parcels_2026/FeatureServer/11/query';
const selector = (q) => /^PIN='([^']+)'$/.exec(q?.where?.[0])?.[1];
async function read(id, get) {
  const r = await get('record', {
    where: "PIN='" + id + "'",
    outFields: '*',
    returnGeometry: 'true',
    outSR: '4326',
    f: 'json',
  });
  const a = r.features?.[0]?.attributes;
  check(
    !r.error &&
      !r.exceededTransferLimit &&
      r.features?.length === 1 &&
      a?.County === 'DESOTO' &&
      a.PIN === id,
    'Missing, ambiguous or conflicting DeSoto parcel',
  );
  const rings = r.features[0].geometry?.rings;
  const inside = (x, y) =>
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x > -90.4 &&
    x < -89.6 &&
    y > 34.65 &&
    y < 35.05;
  check(
    inside(a.X, a.Y) &&
      r.spatialReference?.wkid === 4326 &&
      rings?.length &&
      rings.every(
        (ring) =>
          ring.length >= 4 &&
          ring.every(([x, y]) => inside(x, y)) &&
          ring[0].join() === ring.at(-1).join(),
      ),
    'Invalid parcel geometry',
  );
  // CITY, STATE and ZIP_CODE follow OWNER_ADDRESS and include out-of-state mail.
  const address = site(a.FULL_ADDR);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    subdivision: clean(a.SUBD_NAME) || null,
    zoning: clean(a.Zoning) || null,
  };
  const location = {
    latitude: a.Y,
    longitude: a.X,
    lot: clean(a.LOT) || null,
    section: null,
    township: null,
    range: null,
    block: null,
  };
  check(Number.isFinite(a.ACREAGE) && a.ACREAGE > 0, 'Invalid parcel acreage');
  return {
    property,
    address,
    location,
    acres: a.ACREAGE,
    rings,
    parcel: { parcel_identifier: id },
  };
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  check(
    pin(id) &&
      Object.keys(input).join() === 'parcel_id' &&
      !Object.keys(params || {}).length,
    'Supply only the exact DeSoto parcel_id with its internal padding',
  );
  await read(id, async (name, fields) => {
    const reply = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: Object.fromEntries(
        Object.entries(fields).map(([k, v]) => [k, [String(v)]]),
      ),
    });
    check(reply.status === 200, 'Public record HTTP ' + reply.status);
    const result = reply.json();
    await tools.capture.save(name, reply);
    return result;
  });
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
