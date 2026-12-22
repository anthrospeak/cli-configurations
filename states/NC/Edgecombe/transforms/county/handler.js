// City of Rocky Mount, Edgecombe County parcel snapshot. The owner address
// columns and unallocated sale price are deliberately outside the projection.
const fields =
  'parcel,pin,pinsuf,linkpin,location,propdescr,subdivisio,zone,acreage,landval,bldgval,netval,deferred,deeddate,bk_pg,deeddatest'.split(
    ',',
  );
const valid = (id) =>
  typeof id === 'string' && /^(?!0000-00-0000)\d{4}-\d{2}-\d{4}$/.test(id);
function query(id) {
  return {
    method: 'GET',
    url: 'https://services.arcgis.com/4MdqIsNzxG7xyTvf/arcgis/rest/services/Public_Notification_Edgecombe_Parcels/FeatureServer/12/query',
    multiValueQueryString: {
      where: ["parcel='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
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
    a?.parcel === id &&
    a.pin === id.replace(/-/g, '') &&
    a.pinsuf === '00' &&
    a.linkpin === a.pin + a.pinsuf &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
const clean = (v) => v?.trim().replace(/\s+/g, ' ').toUpperCase() || '';
const suffixes =
  'Rd St Ln Dr Ct Trl Ave Way Cir Pl Blvd Loop Ter Hwy Path Run Trce Pkwy Sq Xing Pt Cv Aly Park Ext Bnd Walk Vw Crk Grv Holw Mnr Mtn Rdg Hl'.split(
    ' ',
  );
const direction = /^(N|NE|E|SE|S|SW|W|NW)$/;
const invalid =
  /\b(?:BOX|UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|UNAVAILABLE|VACANT|MULTIPLE|VARIOUS|MISSING|NOT AVAILABLE|REDACTED|NA|TBA|UNK|TEST)\b/;
function address(line) {
  const match =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    );
  if (!match || invalid.test(line)) return null;
  const [, number, street, unit] = match;
  if (unit && /^(?:0+|APT|UNIT|STE|SUITE)$/.test(unit)) return null;
  const parts = street.split(' ');
  const pre = direction.test(parts[0]) ? parts.shift() : null;
  const post = direction.test(parts.at(-1)) ? parts.pop() : null;
  const suffix = suffixes.find((s) => s.toUpperCase() === parts.at(-1)) || null;
  if (suffix) parts.pop();
  const name = parts.join(' ');
  const route = /^(?:US |NC )?HWY (\d+[A-Z]?)$/.exec(name);
  if (
    !route &&
    (!suffix ||
      !/^(?:[A-Z][A-Z '-]*|\d+(?:ST|ND|RD|TH))$/.test(name) ||
      /\b(?:APT|UNIT|LOT|STE|SUITE|BLDG|AND|OR|RD|LN|DR|CT|STREET|ROAD)\b/.test(
        name,
      ) ||
      parts.some((p) => direction.test(p)))
  )
    return null;
  // The layer covers Edgecombe County, NC. No site city or ZIP is supplied.
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Edgecombe',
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
const point = (p) =>
  Number.isFinite(p?.x) &&
  Number.isFinite(p?.y) &&
  p.x > -78 &&
  p.x < -77 &&
  p.y > 35.5 &&
  p.y < 36.3;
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
    /^parcel='([\d-]+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
  if (
    !valid(id) ||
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
  const { attributes: a, centroid, geometry } = data.features[0];
  if (
    ['location', 'propdescr', 'subdivisio', 'zone'].some(
      (k) => a[k] != null && typeof a[k] !== 'string',
    )
  )
    return ctx.reject('INVALID_ATTRIBUTE_TYPE');
  if (!clean(a.location)) return ctx.skip('NO_SITUS');
  const site = address(clean(a.location));
  if (!site) return ctx.reject('INVALID_SITUS');
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !point(centroid)
  )
    return ctx.reject('INVALID_CENTROID');
  const description = clean(a.propdescr);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text:
      description &&
      description !== clean(a.location) &&
      !invalid.test(description)
        ? a.propdescr.trim()
        : null,
  };
  if (clean(a.subdivisio) && !invalid.test(clean(a.subdivisio)))
    property.subdivision = a.subdivisio.trim();
  if (clean(a.zone) && !invalid.test(clean(a.zone)))
    property.zoning = a.zone.trim();
  const lot = /^(?:LT|LOT) (\d+[A-Z]?)(?:$| (?!AND\b|THRU\b|TO\b)[A-Z])/.exec(
    description,
  );
  const location = {
    longitude: centroid.x,
    latitude: centroid.y,
    section: null,
    township: null,
    range: null,
    block: null,
    lot: property.property_legal_description_text && lot ? lot[1] : null,
  };
  const rings = geometry?.rings;
  if (
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (ring) =>
        !Array.isArray(ring) ||
        ring.length < 4 ||
        ring.some(
          (p) =>
            !Array.isArray(p) || p.length !== 2 || !point({ x: p[0], y: p[1] }),
        ) ||
        ring[0].join() !== ring.at(-1).join() ||
        new Set(ring.map((p) => p.join())).size < 3,
    )
  )
    return ctx.reject('INVALID_BOUNDARY');
  if (a.acreage != null && (!Number.isFinite(a.acreage) || a.acreage < 0))
    return ctx.reject('INVALID_ACREAGE');
  // Esri exterior rings are clockwise. Publishing a hole as another polygon
  // would add land to the parcel. Keep those boundaries in the capture only.
  let hasHole = false;
  for (const ring of rings) {
    const [x, y] = ring[0];
    let area = 0;
    for (let i = 1; i < ring.length; i++) {
      const [u, v] = ring[i - 1],
        [s, t] = ring[i];
      area += (u - x) * (t - y) - (s - x) * (v - y);
    }
    if (area === 0) return ctx.reject('DEGENERATE_BOUNDARY');
    if (area > 0) hasHole = true;
  }
  if (hasHole && rings.length === 1)
    return ctx.reject('INVALID_RING_ORIENTATION');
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
  trace('parcel', 'property', 'parcel_identifier');
  if (property.property_legal_description_text)
    trace('propdescr', 'property', 'property_legal_description_text');
  if (property.subdivision) trace('subdivisio', 'property', 'subdivision');
  if (property.zoning) trace('zone', 'property', 'zoning');
  for (const field of ['lot', 'block'])
    if (location[field]) trace('propdescr', 'location', field);
  for (const [k, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', k], {
      entity: 'location',
      field,
    });
  for (const [key, value] of Object.entries(site))
    if (value && !['country_code', 'state_code', 'county_name'].includes(key))
      trace('location', 'normalized_address', key);
  await put('property', property);
  await link(
    'property_has_address',
    'property',
    await put('normalized_address', site),
  );
  await link(
    'property_has_location',
    'property',
    await put('location', location),
  );
  await link(
    'property_has_file',
    'property',
    await put('file', {
      name: 'Edgecombe County parcel ' + id + '.json',
      original_url: archive.sourceUrl,
    }),
  );
  trace('parcel', 'parcel', 'parcel_identifier');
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
  if (a.acreage > 0) {
    trace('acreage', 'lot', 'lot_size_acre');
    trace('acreage', 'lot', 'lot_type');
    await link(
      'property_has_lot',
      'property',
      await put('lot', {
        lot_size_acre: a.acreage,
        lot_type:
          a.acreage > 0.25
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
