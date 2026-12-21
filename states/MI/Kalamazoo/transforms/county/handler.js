// Kalamazoo County's public 2025 tax roll view, layer 11. No mailing or owner fields.
const fields =
  'PELNUMBER,PCOMBINED,PSSNUMBER,PDRESSDIR,PSSSTREET,PDRESSAPT,PRESSCITY,PESSSTATE,PDRESSZIP,PRTYCLSTXT,legaldesc,Acres,SAR1_MBOR,prv_mbor,TAX,prv_tax,P_PERCENT'.split(
    ',',
  );
const isParcel = (id) =>
  typeof id === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9 .-]{0,58}[A-Za-z0-9]$/.test(id);

function request(id) {
  return {
    url: 'https://services3.arcgis.com/RGltUbqpl4h9E3Qh/arcgis/rest/services/Parcels_2025_view/FeatureServer/11/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PELNUMBER='" + id + "'"],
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
  const row = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    row?.PELNUMBER === id &&
    Object.keys(row).length === fields.length &&
    fields.every((k) => Object.hasOwn(row, k))
  );
}
// PCOMBINED contains the site street. Separate street components can be null.
const clean = (v) => (v ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
const unknown =
  /\b(?:UNKNOWN|REDACTED|UNDEFINED|NONE|NULL|VACANT|TBD|N\/?A|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDETERMINED|VARIOUS|MULTIPLE|ADDRESS|NO SITE|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|NO CITY|MULTI|XX+)\b/;
const directions = /^(N|S|W|E|NW|NE|SW|SE)$/;
const types =
  'Ave Blvd Cir Ct Dr Hwy Ln Pkwy Pl Rd Sq St Ter Trl Way Xing Run Path Loop Grv Blf Vw Trce Pass Rdg Lk Plz Pt'.split(
    ' ',
  );
const spelled = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
};
function address(a) {
  if (
    [
      'PCOMBINED',
      'PDRESSDIR',
      'PSSSTREET',
      'PDRESSAPT',
      'PRESSCITY',
      'PESSSTATE',
    ].some((k) => a[k] != null && typeof a[k] !== 'string')
  )
    return null;
  const city = clean(a.PRESSCITY),
    street = clean(a.PCOMBINED),
    unitText = clean(a.PDRESSAPT);
  if (
    clean(a.PESSSTATE) !== 'MI' ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !Number.isInteger(a.PDRESSZIP) ||
    !/^4[89]\d{3}$/.test(String(a.PDRESSZIP)) ||
    [street, city, unitText].some((s) => unknown.test(s))
  )
    return null;
  const marker =
    /(?:^| )(?:(?:APT|UNIT|SUITE|STE) |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/;
  const embedded = marker.exec(street);
  const separate = unitText.replace(/^(?:(?:UNIT|SUITE|STE|APT) |# ?)/, '');
  if (
    unitText &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(separate) ||
      (embedded && embedded[1] !== separate))
  )
    return null;
  const unit = embedded?.[1] || separate || null;
  if (unit && /^(?:UNIT|APT|SUITE|STE|0+)$/.test(unit)) return null;
  const words = street.replace(marker, '').split(' ');
  const number = words.shift();
  if (
    !/^[1-9]\d{0,5}$/.test(number) ||
    /^9{5,}$/.test(number) ||
    (a.PSSNUMBER != null && a.PSSNUMBER !== Number(number))
  )
    return null;
  // Single-letter road names (e.g. W B AVE) are common in Kalamazoo.
  const pre =
    words.length > 2 && directions.test(words[0]) ? words.shift() : null;
  if (
    (clean(a.PDRESSDIR) && clean(a.PDRESSDIR) !== pre) ||
    (clean(a.PSSSTREET) && clean(a.PSSSTREET) !== words.join(' '))
  )
    return null;
  const post =
    words.length > 2 && directions.test(words.at(-1)) ? words.pop() : null;
  const last = words.pop();
  const suffix = spelled[last] || types.find((t) => t.toUpperCase() === last);
  const name = words.join(' ');
  if (
    !suffix ||
    (name.length > 1 && /^(?:N|S|E|W) /.test(name)) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:P[ .]*O[ .]*BOX|APT|UNIT|STE|SUITE|LOT|BLDG|BOX|FLOOR|FL|RM)\b/.test(
      name,
    ) ||
    /\b\d+$/.test(name)
  )
    return null;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: city,
    state_code: 'MI',
    county_name: 'Kalamazoo',
    country_code: 'US',
    postal_code: String(a.PDRESSZIP),
    plus_four_postal_code: null,
    route_number: null,
  };
}

function property(a) {
  const p = {
    parcel_identifier: a.PELNUMBER,
    property_type: 'LandParcel',
    property_legal_description_text: a.legaldesc?.trim() || null,
  };
  const text = clean(a.PRTYCLSTXT);
  const classification =
    /^\d+ - (AGRICULTURAL|COMMERCIAL|INDUSTRIAL|RESIDENTIAL)\b/.exec(text)?.[1];
  if (classification)
    p.property_usage_type =
      classification[0] + classification.slice(1).toLowerCase();
  if (/ - IMPROVED$/.test(text)) p.build_status = 'Improved';
  if (/ - VACANT$/.test(text)) p.build_status = 'VacantLand';
  if (/\b(?:CONDO|CONDOMINIUM)\b/.test(text))
    p.ownership_estate_type = 'Condominium';
  return p;
}
function inExtent(x, y) {
  // Rounded outwards from the published layer extent. Never use road coordinates as parcel coordinates.
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= -85.78 &&
    x <= -85.29 &&
    y >= 42.06 &&
    y <= 42.43
  );
}
function matches(req, id) {
  const expected = request(id),
    q = req?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    req?.method === 'GET' &&
    req.url === expected.url &&
    req.headers == null &&
    req.body == null &&
    req.json == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    )
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    captures = archive?.captures;
  if (
    !Array.isArray(captures) ||
    captures.length !== 1 ||
    captures[0]?.name !== 'parcels'
  )
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const req = captures[0].request;
  const id =
    archive.request_identifier ??
    /^PELNUMBER='([^']+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
  if (
    !isParcel(id) ||
    !matches(req, id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH');
  let data;
  try {
    data = JSON.parse(await ctx.readCapture('parcels'));
  } catch {
    return ctx.reject('MALFORMED_PARCEL_CAPTURE');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('PARCEL_SERVICE_UNAVAILABLE');
  if (!exact(data, id)) return ctx.reject('CONFLICTING_OR_INCOMPLETE_PARCEL');
  const { attributes: a, centroid: c } = data.features[0];
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !inExtent(c?.x, c?.y)
  )
    return ctx.reject('INVALID_PARCEL_CENTROID');
  if (
    [a.legaldesc, a.PRTYCLSTXT].some((v) => v != null && typeof v !== 'string')
  )
    return ctx.reject('INVALID_PROPERTY_TEXT');
  if (!a.PCOMBINED && !a.PSSNUMBER && !a.PSSSTREET)
    return ctx.skip('NO_NUMBERED_SITE');
  const site = address(a);
  if (!site) return ctx.reject('INVALID_OR_CONFLICTING_SITUS');
  const p = property(a);
  if (p.ownership_estate_type === 'Condominium' && !site.unit_identifier)
    return ctx.reject('MISSING_CONDOMINIUM_UNIT');
  // Only an explicit, unambiguous SEC heading supports a section.
  const sections = [
    ...new Set(
      [
        ...(p.property_legal_description_text?.matchAll(
          /\bSEC(?:TION)?\.? +(\d{1,2})-\d{1,2}-\d{1,2}\b/gi,
        ) ?? []),
      ].map((m) => m[1]),
    ),
  ];
  const section =
    sections.length === 1 &&
    Number(sections[0]) >= 1 &&
    Number(sections[0]) <= 36
      ? sections[0]
      : null;
  const location = {
    latitude: c.y,
    longitude: c.x,
    township: null,
    range: null,
    section,
    lot: null,
    block: null,
  };
  // Esri exterior rings are clockwise. The schema cannot represent interior holes.
  const rings = data.features[0].geometry?.rings;
  if (!Array.isArray(rings) || !rings.length)
    return ctx.reject('MISSING_BOUNDARY');
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (pt) => !Array.isArray(pt) || pt.length !== 2 || !inExtent(...pt),
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return ctx.reject('INVALID_RING');
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
    if (area === 0) return ctx.reject('DEGENERATE_RING');
    if (area < 0) return ctx.block('UNSUPPORTED_INTERIOR_RING');
  }
  const acres = a.Acres;
  if (acres != null && (!Number.isFinite(acres) || acres < 0))
    return ctx.reject('INVALID_ACREAGE');
  const original_url =
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  if (
    archive.sourceUrl != null &&
    (typeof archive.sourceUrl !== 'string' ||
      archive.sourceUrl.replace(/\+/g, '%20') !== original_url)
  )
    return ctx.reject('PARCEL_URL_MISMATCH');
  const file = { name: 'Kalamazoo County 2025 parcel ' + id, original_url };
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  const source = 'source_http_request_parcels';
  async function link(type, from, to) {
    await ctx.writeRelationship({
      type,
      from,
      to,
      name: 'rel_' + type + '_' + from + '_' + to,
    });
  }
  async function put(type, value, name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  trace('PELNUMBER', 'property', 'parcel_identifier');
  for (const field of [
    'build_status',
    'property_usage_type',
    'ownership_estate_type',
  ])
    if (p[field]) trace('PRTYCLSTXT', 'property', field);
  if (p.property_legal_description_text)
    trace('legaldesc', 'property', 'property_legal_description_text');
  for (const [field, key] of Object.entries({
    street_number: 'PCOMBINED',
    street_name: 'PCOMBINED',
    street_pre_directional_text: 'PCOMBINED',
    street_suffix_type: 'PCOMBINED',
    street_post_directional_text: 'PCOMBINED',
    unit_identifier: clean(a.PDRESSAPT) ? 'PDRESSAPT' : 'PCOMBINED',
    city_name: 'PRESSCITY',
    state_code: 'PESSSTATE',
    postal_code: 'PDRESSZIP',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  for (const [k, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcels', ['features', 0, 'centroid', k], {
      entity: 'location',
      field,
    });
  if (section) trace('legaldesc', 'location', 'section');
  await ctx.writeJson(source, req);
  await put('property', p);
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
  await link('property_has_file', 'property', await put('file', file));
  trace('PELNUMBER', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await put('parcel', { parcel_identifier: id }),
  );
  for (const [i, ring] of rings.entries()) {
    const name = 'geometry_' + i;
    const polygon = ring.map(([longitude, latitude]) => ({
      longitude,
      latitude,
    }));
    ctx.map('parcels', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    });
    await link(
      'parcel_has_geometry',
      'parcel',
      await put('geometry', { polygon }, name),
    );
  }
  if (acres > 0) {
    const lot = {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560) || null,
      lot_type:
        acres > 0.25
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
    };
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      if (lot[field]) trace('Acres', 'lot', field);
    await link('property_has_lot', 'property', await put('lot', lot));
  }
}
