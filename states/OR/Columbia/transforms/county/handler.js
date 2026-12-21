const required = ['lots'];
// City of Vernonia Land Use. Match exactly one whole account string.
// Comma-delimited lots cannot establish one parcel per account.
const valid = (id) => typeof id === 'string' && /^[0-9]{1,10}$/.test(id) && !/^0+$/.test(id);
const base = 'https://gis.vernonia-or.gov/server/rest/services/LandUse/Land_Use/MapServer/';
const fields = 'ACCOUNT_IDS,TAXLOT_ID,ADDRESS,ACRES,SQ_FEET';
function request(id) {
  return {
    url: base + '40' + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["ACCOUNT_IDS='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false;
  const a = data.features[0]?.attributes;
  if (
    typeof a?.TAXLOT_ID !== 'string' ||
    !/^[0-9A-Z]{8,25}$/.test(a.TAXLOT_ID) ||
    Object.keys(a).sort().join() !== fields.split(',').sort().join()
  )
    return false;
  return a.ACCOUNT_IDS === id;
}
function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    Object.keys(actual).length === 3 &&
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

const invalid = Symbol('invalid'),
  transient = Symbol('transient');
function evidence(ctx, name, expected) {
  const capture = ctx.input.captures.captures.find((c) => c.name === name);
  if (!sameRequest(capture?.request, expected)) throw invalid;
  const text = ctx.readCaptureBytes(name).toString();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) throw transient;
  if (!data || data.error || data.exceededTransferLimit) throw invalid;
  return data;
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures)) return ctx.block('UNSUPPORTED_ARCHIVE');
  const names = archive.captures.map((c) => c?.name).sort();
  if (names.length !== required.length || names.some((n, i) => n !== required[i]))
    return ctx.reject('INVALID_CAPTURE_SET');
  if (names.some((n) => !ctx.input.capture_documents?.[n]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  let record;
  try {
    record = verify(ctx, archive);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    if (e === transient) return ctx.retry('SOURCE_TEMPORARY');
    throw e;
  }
  if (record.skip) return ctx.skip(record.skip);
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const req = (n) => 'source_http_request_' + n;
  for (const c of archive.captures) {
    await ctx.writeJson(req(c.name), c.request);
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    );
  }
  async function entity(type, value, source = required[0], name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, req(source));
    return name;
  }
  await write(ctx, record, entity, link);
}
// ArcGIS outer rings are clockwise. Do not publish holes as standalone parcels.
function boundaries(data) {
  const rings = data.features[0].geometry?.rings;
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length
  )
    return null;
  const polygons = [];
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -123.29 ||
          p[0] > -123.12 ||
          p[1] < 45.8 ||
          p[1] > 45.9,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null;
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
    if (area <= 0) return null;
    polygons.push(ring.map(([longitude, latitude]) => ({ longitude, latitude })));
  }
  return polygons;
}
function interior(polygon) {
  let lo = Infinity,
    hi = -Infinity;
  for (const p of polygon) {
    lo = Math.min(lo, p.latitude);
    hi = Math.max(hi, p.latitude);
  }
  const latitude = (lo + hi) / 2;
  const xs = [];
  for (let i = 1; i < polygon.length; i++) {
    const a = polygon[i - 1],
      b = polygon[i];
    if (a.latitude > latitude !== b.latitude > latitude)
      xs.push(
        a.longitude +
          ((b.longitude - a.longitude) * (latitude - a.latitude)) / (b.latitude - a.latitude),
      );
  }
  xs.sort((a, b) => a - b);
  if (!xs.length || xs.length % 2) return null;
  let width = 0,
    longitude;
  for (let i = 0; i < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > width) {
      width = xs[i + 1] - xs[i];
      longitude = (xs[i] + xs[i + 1]) / 2;
    }
  }
  return width > 0 ? { longitude, latitude } : null;
}

function situs(raw) {
  if (typeof raw !== 'string' || /[\r\n]/.test(raw)) throw invalid;
  const line = raw.trim().replace(/\s+/g, ' ').toUpperCase();
  const unit = / (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  const words = (unit ? line.slice(0, unit.index) : line).split(' ');
  const number = words.shift();
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/;
  const pre = direction.test(words[0]) ? words.shift() : null;
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const type = words.pop();
  const suffix = 'Ave Blvd Cir Ct Dr Hwy Ln Loop Pl Rd St Ter Trl Way'
    .split(' ')
    .find((x) => x.toUpperCase() === type);
  const street = words.join(' ');
  if (
    !/^[1-9][0-9]{0,5}[A-Z]?$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(street) ||
    /\b[0-9]+\b/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    /\b(?:N|E|S|W|NE|NW|SE|SW|UNKNOWN|UNNAMED|NONE|TBD|VACANT|NULL|NO NAME|UNASSIGNED|PO BOX|P O BOX|LOT|UNIT|APT|STE|SUITE|BLDG|TRLR|SPACE|AND)\b/.test(
      street,
    ) ||
    (unit && /^(?:0+|UNKNOWN|NONE|TBD|NULL)$/.test(unit[1]))
  )
    throw invalid;
  // City, postal code and local municipality are absent from the lot layer.
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Columbia',
    state_code: 'OR',
    country_code: 'US',
  };
}
function parcel(ctx, id) {
  if (!valid(id) || (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id))
    throw invalid;
  const data = evidence(ctx, 'lots', request(id));
  if (!exact(data, id)) throw invalid;
  const a = data.features[0].attributes;
  if (a.ADDRESS === null || (typeof a.ADDRESS === 'string' && !a.ADDRESS.trim()))
    return { skip: 'NO_SITUS' };
  const polygons = boundaries(data);
  const point = polygons && interior(polygons[0]);
  if (!point) throw invalid;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const location = {
    ...point,
    township: null,
    range: null,
    section: null,
    lot: null,
    block: null,
  };
  return { a, property, location, polygons, address: situs(a.ADDRESS) };
}
function trace(ctx, source, key, entity, field) {
  ctx.map(source, ['features', 0, 'attributes', key], { entity, field });
}
async function writeParcel(ctx, { property, location, address, a }, entity, link) {
  trace(ctx, 'lots', 'ACCOUNT_IDS', 'property', 'parcel_identifier');
  for (const [field, value] of Object.entries(address)) {
    if (value != null && (field.startsWith('street_') || field === 'unit_identifier'))
      trace(ctx, 'lots', 'ADDRESS', 'normalized_address', field);
  }
  for (const field of ['latitude', 'longitude'])
    ctx.map('lots', ['features', 0, 'geometry', 'rings', 0], { entity: 'location', field });
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', address));
  await link('property_has_location', 'property', await entity('location', location));
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Vernonia tax lot ' + a.TAXLOT_ID,
      original_url: href(request(a.ACCOUNT_IDS)),
    }),
  );
}
function verify(ctx, archive) {
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const id = archive.request_identifier ?? /^ACCOUNT_IDS='([0-9]+)'$/.exec(where)?.[1];
  const record = parcel(ctx, id);
  if (record.skip) return record;
  const { ACRES: acres, SQ_FEET: sqft } = record.a;
  if (
    (acres !== null && (!Number.isFinite(acres) || acres < 0)) ||
    (sqft !== null && (!Number.isSafeInteger(sqft) || sqft < 0))
  )
    throw invalid;
  // Acres are rounded to hundredths. Prefer reported square feet for the quarter-acre boundary.
  if (acres > 0 && sqft > 0 && Math.abs(acres * 43560 - sqft) > 219) throw invalid;
  return record;
}
async function write(ctx, record, entity, link) {
  await writeParcel(ctx, record, entity, link);
  const { a, polygons } = record;
  trace(ctx, 'lots', 'ACCOUNT_IDS', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.ACCOUNT_IDS }),
  );
  for (const [i, polygon] of polygons.entries()) {
    const name = 'geometry_' + i;
    ctx.map('lots', ['features', 0, 'geometry', 'rings', i], { entity: name, field: 'polygon' });
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', { polygon }, 'lots', name),
    );
  }
  if (!a.ACRES && !a.SQ_FEET) return;
  if (a.ACRES) trace(ctx, 'lots', 'ACRES', 'lot', 'lot_size_acre');
  if (a.SQ_FEET) trace(ctx, 'lots', 'SQ_FEET', 'lot', 'lot_area_sqft');
  trace(ctx, 'lots', a.SQ_FEET ? 'SQ_FEET' : 'ACRES', 'lot', 'lot_type');
  const larger = a.SQ_FEET ? a.SQ_FEET > 10890 : a.ACRES > 0.25;
  await link(
    'property_has_lot',
    'property',
    await entity('lot', {
      ...(a.ACRES ? { lot_size_acre: a.ACRES } : {}),
      lot_area_sqft: a.SQ_FEET || null,
      lot_type: larger ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
