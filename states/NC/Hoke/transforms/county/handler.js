// Hoke County GIS, Operational Layers / Parcels. Field labels are published in
// https://maps.hokecounty.org/maps/assets/config/features.json.
// CITY, STATE_OR_C and ZIP_CODE belong to the owner mailing template.
const fields =
  'TWN_PIN,PHY_ADDRES,STREET_NUM,STREET_NAM,NOTE_1,TOTAL_ACRE,COST_TOTAL,DEED_DATE,DEED_DATE2,DEED_BOOK,DEED_PAGE'.split(
    ',',
  );
const pin = (id) => typeof id === 'string' && /^(?!0{12}$)\d{12}$/.test(id);
function query(id) {
  return {
    method: 'GET',
    url: 'https://maps.hokecounty.org/server/rest/services/OperationalLayers/MapServer/6/query',
    multiValueQueryString: {
      where: ["TWN_PIN='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.TWN_PIN === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
const clean = (value) => value?.trim().replace(/\s+/g, ' ').toUpperCase() || '';
const suffixes =
  'Rd St Ln Dr Ct Trl Ave Way Cir Pl Blvd Loop Ter Hwy Path Run Trce Pkwy Sq Xing Pt Cv Aly Park Ext Bnd Walk Vw Crk Grv Holw Mnr Mtn Rdg Hl'.split(
    ' ',
  );
const longType = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  DRIVE: 'Dr',
  COURT: 'Ct',
  TRAIL: 'Trl',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  PLACE: 'Pl',
  BOULEVARD: 'Blvd',
  TERRACE: 'Ter',
  HIGHWAY: 'Hwy',
  PARKWAY: 'Pkwy',
};
const direction = /^(N|NE|E|SE|S|SW|W|NW)$/;
const invalid =
  /\b(?:BOX|UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|UNAVAILABLE|VACANT|MULTIPLE|VARIOUS|MISSING|NOT AVAILABLE|REDACTED|NA|TBA|UNK|TEST)\b/;
function address(a) {
  const line = clean(a.PHY_ADDRES);
  const m =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    );
  if (!m || invalid.test(line)) return null;
  const [, number, street, unit] = m;
  if (
    (clean(a.STREET_NUM) && clean(a.STREET_NUM) !== number) ||
    (clean(a.STREET_NAM) && clean(a.STREET_NAM) !== street) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE)$/.test(unit))
  )
    return null;
  const parts = street.split(' ');
  const pre = direction.test(parts[0]) ? parts.shift() : null;
  const post = direction.test(parts.at(-1)) ? parts.pop() : null;
  const suffix =
    longType[parts.at(-1)] ||
    suffixes.find((s) => s.toUpperCase() === parts.at(-1)) ||
    null;
  if (suffix) parts.pop();
  const name = parts.join(' ');
  const route = /^(?:(?:US|NC) )?(?:HWY|HIGHWAY) (\d+[A-Z]?)$/.exec(name);
  if (
    !route &&
    (!suffix ||
      !/^[A-Z][A-Z '-]*$/.test(name) ||
      /\b(?:APT|UNIT|LOT|STE|SUITE|BLDG|AND|OR|RD|LN|DR|CT|STREET|ROAD)\b/.test(
        name,
      ) ||
      parts.some((p) => direction.test(p)))
  )
    return null;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Hoke',
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    route_number: route?.[1] || null,
    unit_identifier: unit || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  };
}
function matches(req, id, url) {
  const expected = query(id),
    q = req?.multiValueQueryString;
  if (
    req?.url !== expected.url ||
    req.method !== 'GET' ||
    req.body != null ||
    req.headers != null ||
    req.json != null ||
    !q ||
    Object.keys(q).length !==
      Object.keys(expected.multiValueQueryString).length ||
    !Object.entries(expected.multiValueQueryString).every(
      ([key, v]) =>
        Array.isArray(q[key]) && q[key].length === 1 && q[key][0] === v[0],
    )
  )
    return false;
  return (
    url ===
    req.url +
      '?' +
      Object.entries(q)
        .map(
          ([key, v]) =>
            key +
            '=' +
            encodeURIComponent(v[0]).replace(/%20/g, '+').replace(/'/g, '%27'),
        )
        .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    caps = archive?.captures;
  if (!Array.isArray(caps) || !ctx.input.capture_documents?.parcel)
    return ctx.block('UNSUPPORTED_ARCHIVE');
  if (caps.length !== 1 || caps[0]?.name !== 'parcel')
    return ctx.reject('INVALID_CAPTURE_SET');
  const req = caps[0].request;
  const id =
    archive.request_identifier ??
    /^TWN_PIN='(\d+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
  if (
    !pin(id) ||
    !matches(req, id, archive.sourceUrl) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH');
  const raw = await ctx.readCapture('parcel');
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return ctx.reject('MALFORMED_CAPTURE');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('SERVICE_UNAVAILABLE');
  if (!exact(data, id)) return ctx.reject('INVALID_PARCEL');
  const { attributes: a } = data.features[0];
  if (
    fields.some(
      (k) =>
        !['DEED_DATE', 'TOTAL_ACRE', 'COST_TOTAL'].includes(k) &&
        a[k] != null &&
        typeof a[k] !== 'string',
    )
  )
    return ctx.reject('INVALID_ATTRIBUTE_TYPE');
  if (!clean(a.PHY_ADDRES)) return ctx.skip('NO_SITUS');
  const site = address(a);
  if (!site) return ctx.reject('INVALID_SITUS');
  const description = clean(a.NOTE_1);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text:
      description &&
      !invalid.test(description) &&
      description !== clean(a.PHY_ADDRES)
        ? a.NOTE_1.trim()
        : null,
  };
  const point = ([x, y]) =>
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x > -79.6 &&
    x < -78.8 &&
    y > 34.7 &&
    y < 35.4;
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    return ctx.reject('INVALID_SPATIAL_REFERENCE');
  const rings = data.features[0].geometry?.rings;
  if (
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (ring) =>
        !Array.isArray(ring) ||
        ring.length < 4 ||
        ring.some((p) => !Array.isArray(p) || p.length !== 2 || !point(p)) ||
        ring[0].join() !== ring.at(-1).join() ||
        new Set(ring.map((p) => p.join())).size < 3,
    )
  )
    return ctx.reject('INVALID_BOUNDARY');
  // Area-weighted parcel centroid in the returned WGS84 coordinate plane.
  // Translate to a local origin for precision. Esri holes subtract from area.
  const [x0, y0] = rings[0][0];
  let area = 0,
    mx = 0,
    my = 0,
    hasHole = false;
  for (const ring of rings) {
    let part = 0;
    for (let i = 1; i < ring.length; i++) {
      const x = ring[i - 1][0] - x0,
        y = ring[i - 1][1] - y0;
      const u = ring[i][0] - x0,
        v = ring[i][1] - y0;
      const cross = x * v - y * u;
      part += cross;
      mx += (x + u) * cross;
      my += (y + v) * cross;
    }
    if (part === 0) return ctx.reject('DEGENERATE_BOUNDARY');
    if (part > 0) hasHole = true;
    area += part;
  }
  if (area >= 0) return ctx.reject('INVALID_RING_ORIENTATION');
  const longitude = x0 + mx / (3 * area),
    latitude = y0 + my / (3 * area);
  if (!point([longitude, latitude])) return ctx.reject('INVALID_CENTROID');
  const location = {
    longitude,
    latitude,
    section: null,
    township: null,
    range: null,
    block: null,
    lot: null,
  };
  if (
    a.TOTAL_ACRE != null &&
    (!Number.isFinite(a.TOTAL_ACRE) || a.TOTAL_ACRE < 0)
  )
    return ctx.reject('INVALID_ACREAGE');
  const source = 'source_http_request_parcel';
  let n = 0;
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + ++n });
  const trace = (k, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', k], { entity, field });
  async function put(type, value, key = type) {
    await ctx.writeJson(key, value);
    await link(type + '_has_source_http_request', key, source);
    return key;
  }
  await ctx.writeJson(source, req);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents.parcel,
  );
  trace('TWN_PIN', 'property', 'parcel_identifier');
  if (property.property_legal_description_text)
    trace('NOTE_1', 'property', 'property_legal_description_text');
  for (const [key, value] of Object.entries(site))
    if (value && !['country_code', 'state_code', 'county_name'].includes(key))
      trace('PHY_ADDRES', 'normalized_address', key);
  await put('property', property);
  await link(
    'property_has_address',
    'property',
    await put('normalized_address', site),
  );
  for (const field of ['longitude', 'latitude'])
    ctx.map('parcel', ['features', 0, 'geometry', 'rings'], {
      entity: 'location',
      field,
    });
  await link(
    'property_has_location',
    'property',
    await put('location', location),
  );
  await link(
    'property_has_file',
    'property',
    await put('file', {
      name: 'Hoke County parcel ' + id + '.json',
      original_url: archive.sourceUrl,
    }),
  );
  trace('TWN_PIN', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await put('parcel', { parcel_identifier: id }),
  );
  if (!hasHole)
    for (const [index, ring] of rings.entries()) {
      const key = 'geometry_' + index;
      ctx.map('parcel', ['features', 0, 'geometry', 'rings', index], {
        entity: key,
        field: 'polygon',
      });
      const polygon = ring.map(([longitude, latitude]) => ({
        longitude,
        latitude,
      }));
      await link(
        'parcel_has_geometry',
        'parcel',
        await put('geometry', { polygon }, key),
      );
    }
  if (a.TOTAL_ACRE > 0) {
    trace('TOTAL_ACRE', 'lot', 'lot_size_acre');
    trace('TOTAL_ACRE', 'lot', 'lot_type');
    await link(
      'property_has_lot',
      'property',
      await put('lot', {
        lot_size_acre: a.TOTAL_ACRE,
        lot_type:
          a.TOTAL_ACRE > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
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
}
