const required = ['lots', 'values'];
// City of Vernonia Land Use. Match exactly one whole account string.
// Comma-delimited lots cannot establish one parcel per account.
const valid = (id) => typeof id === 'string' && /^[0-9]{1,10}$/.test(id) && !/^0+$/.test(id);
const base = 'https://gis.vernonia-or.gov/server/rest/services/LandUse/Land_Use/MapServer/';
const fields = {
  lots: 'ACCOUNT_IDS,TAXLOT_ID,ADDRESS,ACRES,SQ_FEET',
  values: 'ACCOUNT_ID,TAXLOT_ID,RMV_LAND,RMV_IMPR,RMV_TOTAL,AV_LAND,AV_IMPR,AV_TOTAL',
};
function request(name, id) {
  const lots = name === 'lots';
  return {
    url: base + (lots ? '40' : '50') + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [lots ? "ACCOUNT_IDS='" + id + "'" : 'ACCOUNT_ID=' + id],
      outFields: [fields[name]],
      returnGeometry: [String(lots)],
      ...(lots ? { outSR: ['4326'] } : {}),
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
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
    Object.keys(a).sort().join() !== fields[name].split(',').sort().join()
  )
    return false;
  // Layer 50 declares an integer. Compare its decimal text to the original
  // selector, never cast the selector or drop leading zeroes to force a match.
  return name === 'lots'
    ? a.ACCOUNT_IDS === id
    : Number.isSafeInteger(a.ACCOUNT_ID) && String(a.ACCOUNT_ID) === id;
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
  const data = evidence(ctx, 'lots', request('lots', id));
  if (!exact('lots', data, id)) throw invalid;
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
      original_url: href(request('lots', a.ACCOUNT_IDS)),
    }),
  );
}
function verify(ctx, archive) {
  const id = archive.request_identifier;
  const assembly = archive.assembly;
  if (
    !valid(id) ||
    assembly?.record_key !== id ||
    assembly.dataset !== 'assessments' ||
    assembly.assembler !== 'by_account' ||
    !Array.isArray(assembly.sources) ||
    assembly.sources.length !== 2
  )
    throw invalid;
  for (const c of archive.captures) {
    const s = assembly.sources.find((s) => s?.source_id === c.name),
      p = c.provenance;
    if (
      !s ||
      p?.source_id !== c.name ||
      p.original_name !== c.name ||
      p.input_key !== s.key ||
      !/^[a-f0-9]{64}$/.test(s.sha256) ||
      p.input_sha256 !== s.sha256 ||
      !sameRequest(p.original_request, request(c.name, id))
    )
      throw invalid;
  }
  const record = parcel(ctx, id);
  const data = evidence(ctx, 'values', request('values', id));
  if (!exact('values', data, id)) throw invalid;
  const a = data.features[0].attributes;
  if (record.skip) return record;
  if (a.TAXLOT_ID !== record.a.TAXLOT_ID) throw invalid;
  for (const kind of ['RMV', 'AV']) {
    const [land, impr, total] = ['LAND', 'IMPR', 'TOTAL'].map((k) => a[kind + '_' + k]);
    if (
      [land, impr, total].some((x) => x !== null && (!Number.isSafeInteger(x) || x < 0)) ||
      (total !== null &&
        ((land ?? 0) + (impr ?? 0) > total ||
          (land !== null && impr !== null && land + impr !== total)))
    )
      throw invalid;
  }
  if (!a.RMV_TOTAL && !a.AV_TOTAL && !a.RMV_LAND && !a.RMV_IMPR) return { skip: 'NO_VALUATION' };
  // No levy, fiscal period or assessment year in the city table.
  record.tax = {
    tax_year: null,
    property_building_amount: a.RMV_IMPR,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (a.RMV_LAND !== null) record.tax.property_land_amount = a.RMV_LAND;
  if (a.RMV_TOTAL !== null) record.tax.property_market_value_amount = a.RMV_TOTAL;
  if (a.AV_TOTAL !== null) record.tax.property_assessed_value_amount = a.AV_TOTAL;
  return record;
}
async function write(ctx, record, entity, link) {
  await writeParcel(ctx, record, entity, link);
  const { tax, a } = record;
  for (const [key, field] of Object.entries({
    RMV_LAND: 'property_land_amount',
    RMV_IMPR: 'property_building_amount',
    RMV_TOTAL: 'property_market_value_amount',
    AV_TOTAL: 'property_assessed_value_amount',
  }))
    if (tax[field] != null) trace(ctx, 'values', key, 'tax', field);
  await link('property_has_tax', 'property', await entity('tax', tax, 'values'));
  await link(
    'tax_has_file',
    'tax',
    await entity(
      'file',
      {
        name: 'Vernonia assessment ' + a.TAXLOT_ID,
        original_url: href(request('values', a.ACCOUNT_IDS)),
      },
      'values',
      'file_values',
    ),
  );
}
