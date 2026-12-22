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
async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures;
  const q = caps[0]?.request?.multiValueQueryString;
  const id = selector(q);
  check(pin(id), 'Missing direct parcel query');
  const keys = new Map();
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const data = await read(id, async (name, fields) => {
    const c = caps.find((x) => x.name === name),
      r = c?.request,
      p = r?.multiValueQueryString;
    check(
      !keys.has(name) &&
        r?.method === 'GET' &&
        r.url === url &&
        r.body == null &&
        p &&
        Object.keys(p).length === Object.keys(fields).length &&
        Object.entries(fields).every(
          ([k, v]) =>
            Array.isArray(p[k]) && p[k].length === 1 && p[k][0] === String(v),
        ),
      'Unexpected query for ' + name,
    );
    const doc = ctx.input.capture_documents?.[name];
    check(doc, 'Missing embedded ' + name);
    const req = 'source_http_request_' + name;
    keys.set(name, req);
    await ctx.writeJson(req, r);
    await link('source_http_request_has_source_document', req, doc);
    return JSON.parse(ctx.readCaptureBytes(name).toString());
  });
  check(keys.size === caps.length, 'Unexpected captures');
  async function entity(type, fields, source = 'record', index = '') {
    const name = type + index;
    await ctx.writeJson(name, fields);
    for (const s of [].concat(source))
      await link(type + '_has_source_http_request', name, keys.get(s));
    return name;
  }
  const attach = async (type, fields, source, index) =>
    link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      await entity(type, fields, source, index),
    );
  await entity('property', data.property, data.sources);
  await attach('normalized_address', data.address);
  await attach('location', data.location);
  await attach('parcel', { parcel_identifier: id });
  if (data.acres > 0) {
    await attach(
      'lot',
      {
        lot_type: null,
        lot_length_feet: null,
        lot_width_feet: null,
        lot_area_sqft: Math.round(data.acres * 43560),
        lot_size_acre: data.acres,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      data.landSource,
    );
  }
  const geom = {
    latitude: data.location.latitude,
    longitude: data.location.longitude,
  };
  // A single Elephant polygon cannot encode islands or holes.
  if (data.rings.length === 1)
    geom.polygon = data.rings[0].map(([longitude, latitude]) => ({
      longitude,
      latitude,
    }));
  await link('parcel_has_geometry', 'parcel', await entity('geometry', geom));
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
