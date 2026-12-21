const required = ['lots'];
// City of Newberg's Yamhill County Taxlots. Interior spaces belong to the map/lot key.
const valid = (id) =>
  typeof id === 'string' && /^[A-Z0-9][A-Z0-9 ]{5,30}[A-Z0-9]$/.test(id) && /[1-9]/.test(id);
const fields = 'MapTaxlot,SITUS1,SITUS2,SITUSCITY,SITUSZIP,SALEDATE,Shape.STArea()';
function request(id) {
  return {
    url: 'https://portal.newbergoregon.gov/server/rest/services/OpenGOV_Service/MapServer/8/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["MapTaxlot='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const rows = data?.features;
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(rows) ||
    rows.length !== 1
  )
    return false;
  const a = rows[0]?.attributes;
  return a?.MapTaxlot === id && Object.keys(a).sort().join() === fields.split(',').sort().join();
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
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0])
            .replace(/'/g, '%27')
            .replace(/[(]/g, '%28')
            .replace(/[)]/g, '%29'),
      )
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
          p[0] < -123.85 ||
          p[0] > -122.8 ||
          p[1] < 44.99 ||
          p[1] > 45.6,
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

function text(value) {
  if (value == null) return '';
  if (typeof value !== 'string' || /[\r\n]/.test(value)) throw invalid;
  return value.trim().toUpperCase();
}
function situs(a) {
  if (
    text(a.SITUS2) &&
    !/^(?:APT |UNIT |SUITE |STE |# ?)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(text(a.SITUS2))
  )
    throw invalid;
  const raw = [text(a.SITUS1), text(a.SITUS2)].filter(Boolean).join(' ');
  const city = text(a.SITUSCITY),
    zip = text(a.SITUSZIP);
  if (
    city &&
    (!/^[A-Z][A-Z .'-]+$/.test(city) || /^(UNKNOWN|NONE|NULL|TBD|UNASSIGNED)$/.test(city))
  )
    throw invalid;
  const postal = /^([0-9]{5})(?:-([0-9]{4}))?$/.exec(zip);
  if (zip && (!postal || postal[1] === '00000')) throw invalid;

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

  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: city || null,
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
    county_name: 'Yamhill',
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
  if (!text(a.SITUS1)) return { skip: 'NO_SITUS' };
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
  return { a, property, location, polygons, address: situs(a) };
}
function trace(ctx, source, key, entity, field) {
  ctx.map(source, ['features', 0, 'attributes', key], { entity, field });
}
async function writeParcel(ctx, { property, location, address, a }, entity, link) {
  trace(ctx, 'lots', 'MapTaxlot', 'property', 'parcel_identifier');
  for (const [field, value] of Object.entries(address)) {
    if (value != null && (field.startsWith('street_') || field === 'unit_identifier'))
      trace(
        ctx,
        'lots',
        field === 'unit_identifier' && text(a.SITUS2) ? 'SITUS2' : 'SITUS1',
        'normalized_address',
        field,
      );
  }
  if (address.city_name) trace(ctx, 'lots', 'SITUSCITY', 'normalized_address', 'city_name');
  for (const field of ['postal_code', 'plus_four_postal_code'])
    if (address[field]) trace(ctx, 'lots', 'SITUSZIP', 'normalized_address', field);
  for (const field of ['latitude', 'longitude'])
    ctx.map('lots', ['features', 0, 'geometry', 'rings', 0], { entity: 'location', field });
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', address));
  await link('property_has_location', 'property', await entity('location', location));
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Yamhill tax lot ' + a.MapTaxlot,
      original_url: href(request(a.MapTaxlot)),
    }),
  );
}
function verify(ctx, archive) {
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const id = archive.request_identifier ?? /^MapTaxlot='([A-Z0-9 ]+)'$/.exec(where)?.[1];
  if (
    !valid(id) ||
    typeof archive.sourceUrl !== 'string' ||
    archive.sourceUrl.replace(/\+/g, '%20') !== href(request(id))
  )
    throw invalid;
  const record = parcel(ctx, id);
  if (record.skip) return record;
  // Layer 8 stores geometry in WKID 2913 (feet). The attribute is native
  // square feet even though returned vertices are projected to WGS84.
  const area = record.a['Shape.STArea()'];
  if (!Number.isFinite(area) || area < 1 || !Number.isSafeInteger(Math.round(area))) throw invalid;
  return record;
}
async function write(ctx, record, entity, link) {
  await writeParcel(ctx, record, entity, link);
  const { a, polygons } = record;
  trace(ctx, 'lots', 'MapTaxlot', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.MapTaxlot }),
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
  const area = a['Shape.STArea()'];
  for (const field of ['lot_area_sqft', 'lot_type'])
    trace(ctx, 'lots', 'Shape.STArea()', 'lot', field);
  const larger = area > 10890;
  await link(
    'property_has_lot',
    'property',
    await entity('lot', {
      lot_area_sqft: Math.round(area),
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
