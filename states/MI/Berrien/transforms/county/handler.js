const service =
  'https://services5.arcgis.com/v2WhhBBaFU3T6oWm/arcgis/rest/services/';
const pinOK = (s) =>
  typeof s === 'string' && /^11-\d{2}-\d{4}-\d{4}-\d{2}-\d$/.test(s);
function query(path, where, fields, options = {}) {
  return {
    url: service + path + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
      ...options,
    },
  };
}
function one(data, fields) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null;
  const a = data.features[0]?.attributes;
  return a && Object.keys(a).sort().join() === fields.split(',').sort().join()
    ? a
    : null;
}
const parcelFields =
  'PIN,Propaddrnu,propaddrdi,propstre_1,propStre_2,Full_Address,propcity,propstate,propzip,propclass,Acres';
function parcelRequest(pin) {
  return query(
    'Berrien_County_Parcels_2024/FeatureServer/1',
    "PIN='" + pin + "'",
    parcelFields,
    { returnGeometry: ['true'], returnCentroid: ['true'], outSR: ['4326'] },
  );
}
function same(actual, expected) {
  const q = actual?.multiValueQueryString,
    fields = expected?.multiValueQueryString;
  return (
    !!fields &&
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    Object.keys(actual).length === 3 &&
    !!q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}
const clean = (s) =>
  typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '';
const directions = /^(N|S|E|W|NE|NW|SE|SW)$/;
const suffixes =
  'Ctr Rd Ter Pkwy Lndg Trl Hwy Way Cres Blvd Cir Dr Ct Ave Ln Pl St Sq Trce Rdg Blf Cv Pt Loop'.split(
    ' ',
  );
function address(a) {
  const pre = clean(a.propaddrdi),
    street = clean(a.propstre_1),
    suffix = clean(a.propStre_2),
    city = clean(a.propcity);
  const full = clean(a.Full_Address);
  if (
    !Number.isSafeInteger(a.Propaddrnu) ||
    a.Propaddrnu < 1 ||
    a.Propaddrnu > 99999 ||
    !street ||
    [a.propaddrdi, a.propStre_2].some(
      (x) => x != null && typeof x !== 'string',
    ) ||
    (pre && !directions.test(pre)) ||
    full !== [a.Propaddrnu, pre, street, suffix].filter(Boolean).join(' ') ||
    !/^[A-Z][A-Z .'-]+$/.test(city) ||
    a.propstate !== 'MI' ||
    !Number.isInteger(a.propzip) ||
    !/^49[01]\d\d$/.test(String(a.propzip)) ||
    /\b(UNKNOWN|VACANT|NONE|NULL|TBD|UNASSIGNED|UNNAMED|UNAVAILABLE|REDACTED|VARIOUS|MULTIPLE|UNKN|UNK|N A|NA|TEST|NO ADDRESS|NO NAME|NO SITUS|NOT ASSIGNED|P O BOX|PO BOX|LOT|PARCEL|X+)\b/.test(
      (full + ' ' + city).replaceAll('.', ''),
    )
  )
    return null;
  // secondaryu follows the assessing unit. Only an explicit street-line
  // designator identifies an apartment or suite.
  const line = [street, suffix].filter(Boolean).join(' ');
  const marker =
    /(?:^| )(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = marker.exec(line)?.[1] ?? null;
  const words = line.replace(marker, '').split(' ');
  const post =
    words.length > 2 && directions.test(words.at(-1)) ? words.pop() : null;
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    COURT: 'Ct',
    HIGHWAY: 'Hwy',
    BOULEVARD: 'Blvd',
    CIRCLE: 'Cir',
    TRAIL: 'Trl',
    PLACE: 'Pl',
  };
  const token = words.at(-1);
  const type =
    suffixes.find((t) => t.toUpperCase() === token) ?? aliases[token] ?? null;
  if (type) words.pop();
  const name = words.join(' '),
    route = /^(?:US|M|US HWY|STATE HWY)[ -](\d+[A-Z]?)$/.exec(name);
  if (
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    (!type && !route && name !== 'BROADWAY') ||
    /\b(?:APT|UNIT|BLDG|STE|SUITE|LOT|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    /^(?:0+|\d+-\d+)$/.test(unit)
  )
    return null;
  return {
    street_number: String(a.Propaddrnu),
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: route?.[1] ?? null,
    city_name: city,
    state_code: a.propstate,
    postal_code: String(a.propzip),
    plus_four_postal_code: null,
    county_name: 'Berrien',
    country_code: 'US',
  };
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    caps = archive?.captures;
  if (!Array.isArray(caps)) return ctx.block('UNSUPPORTED_ARCHIVE');
  if (
    caps.length !== required.length ||
    required.some((name) => !caps.some((c) => c?.name === name))
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (required.some((name) => !ctx.input.capture_documents?.[name]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  const data = {},
    requests = {};
  for (const c of caps) {
    try {
      data[c.name] = JSON.parse(ctx.readCaptureBytes(c.name).toString());
    } catch {
      return ctx.reject('INVALID_JSON');
    }
    if ([429, 502, 503, 504].includes(data[c.name]?.error?.code))
      return ctx.retry('TEMPORARY_SOURCE_ERROR');
    requests[c.name] = c.request;
  }
  const a = one(data.parcels, parcelFields),
    pin = a?.PIN;
  if (
    !pinOK(pin) ||
    !same(requests.parcels, parcelRequest(pin)) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== pin)
  )
    return ctx.reject('INVALID_PARCEL_EVIDENCE');
  const record = verify(archive, data, requests, a);
  if (!record) return ctx.reject('INVALID_RECORD_EVIDENCE');
  if (a.Propaddrnu === 0 && /^0(?: |$)/.test(clean(a.Full_Address)))
    return ctx.skip('UNNUMBERED_PARCEL');
  const site = address(a);
  if (!site) return ctx.reject('MISSING_OR_CONFLICTING_SITUS');
  const trace = (source, key, entity, field) =>
    ctx.map(source, ['features', 0, 'attributes', key], { entity, field });
  for (const [field, value] of Object.entries(site)) {
    if (!value || ['country_code', 'county_name'].includes(field)) continue;
    const column =
      {
        street_number: 'Propaddrnu',
        street_pre_directional_text: 'propaddrdi',
        city_name: 'propcity',
        state_code: 'propstate',
        postal_code: 'propzip',
      }[field] ?? 'Full_Address';
    trace('parcels', column, 'normalized_address', field);
  }
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const req = (n) => 'source_http_request_' + n;
  for (const c of caps) {
    await ctx.writeJson(req(c.name), c.request);
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    );
  }
  async function entity(type, value, source = 'parcels', name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, req(source));
    return name;
  }
  await entity('normalized_address', site);
  trace('parcels', 'PIN', 'parcel', 'parcel_identifier');
  await entity('parcel', { parcel_identifier: pin });
  await publish({ ctx, trace, link, entity, requests, a, record });
}
const required = ['parcels'];
// EPSG:4326 county extent from Census TIGERweb, rounded outwards.
function inside(x, y) {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= -87.20778 &&
    x <= -86.22281 &&
    y >= 41.75948 &&
    y <= 42.24355
  );
}
function verify(archive, { parcels: d }, requests, a) {
  if (
    archive.assembly ||
    (archive.request_identifier != null &&
      archive.request_identifier !== a.PIN) ||
    d.geometryType !== 'esriGeometryPolygon' ||
    d.spatialReference?.wkid !== 4326 ||
    (d.spatialReference.latestWkid ?? 4326) !== 4326 ||
    (a.Acres != null &&
      (!Number.isFinite(a.Acres) ||
        a.Acres < 0 ||
        !Number.isSafeInteger(Math.round(a.Acres * 43560)))) ||
    (a.propclass != null && !Number.isSafeInteger(a.propclass))
  )
    return null;
  const { centroid, geometry } = d.features[0];
  if (
    !inside(centroid?.x, centroid?.y) ||
    !Array.isArray(geometry?.rings) ||
    !geometry.rings.length
  )
    return null;
  const polygons = [];
  for (const ring of geometry.rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some((p) => !Array.isArray(p) || p.length !== 2 || !inside(...p)) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null;
    // Never turn an interior ring into a second parcel boundary.
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
    if (area <= 0) return null;
    polygons.push(
      ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    );
  }
  return { polygons, centroid };
}
async function publish({ ctx, trace, link, entity, requests, a, record }) {
  const property = {
    parcel_identifier: a.PIN,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  trace('parcels', 'PIN', 'property', 'parcel_identifier');
  // Michigan Treasury real property class codes, improved and vacant.
  const usage = {
    101: 'Agricultural',
    102: 'Agricultural',
    201: 'Commercial',
    202: 'Commercial',
    301: 'Industrial',
    302: 'Industrial',
    401: 'Residential',
    402: 'Residential',
  }[a.propclass];
  if (usage) {
    property.property_usage_type = usage;
    trace('parcels', 'propclass', 'property', 'property_usage_type');
  }
  await entity('property', property);
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_parcel', 'property', 'parcel');
  for (const [key, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcels', ['features', 0, 'centroid', key], {
      entity: 'location',
      field,
    });
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      latitude: record.centroid.y,
      longitude: record.centroid.x,
      township: null,
      range: null,
      section: null,
      block: null,
    }),
  );
  for (const [i, polygon] of record.polygons.entries()) {
    const name = 'geometry_' + i;
    ctx.map('parcels', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    });
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', { polygon }, 'parcels', name),
    );
  }
  if (a.Acres > 0 && Math.round(a.Acres * 43560) > 0) {
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      trace('parcels', 'Acres', 'lot', field);
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_size_acre: a.Acres,
        lot_area_sqft: Math.round(a.Acres * 43560),
        lot_type:
          a.Acres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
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
  }
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Berrien County Parcels 2024',
      original_url: href(requests.parcels),
    }),
  );
}
