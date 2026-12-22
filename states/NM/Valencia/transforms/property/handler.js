const required = ['parcel'];
// Valencia County Assessor parcel map. UPC is a text key beyond safe integer precision.
const url =
  'https://services9.arcgis.com/1W1HM6U4efbQ7mKR/arcgis/rest/services/ValenciaCo12.15.26/FeatureServer/0/query';
const fields = [
  'UPC',
  'Situs',
  'LegalSumma',
  'Subdivisio',
  'Lot',
  'Block',
  'LANDASD',
  'IMPASD',
  'TOTASD',
  'TOTEXMT',
  'NETASD',
];
const valid = (id) =>
  typeof id === 'string' && /^(?!0{19}$)[0-9]{19}$/.test(id);
function request(id) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["UPC='" + id + "'"],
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
    a?.UPC === id &&
    Object.keys(a).length === fields.length &&
    fields.every((key) => Object.hasOwn(a, key))
  );
}
function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.body == null &&
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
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
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const names = archive.captures.map((c) => c?.name).sort();
  if (
    names.length !== required.length ||
    names.some((n, i) => n !== required[i])
  )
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

// Only Situs carries a street address. Unit in the assessor's legal fields
// refers to a subdivision and cannot establish an apartment number.
function address(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) throw invalid;
  const line = value.trim().replace(/\s+/g, ' ').toUpperCase();
  if (
    /\b(?:NO ADDRESS|NO NAME|VACANT|UNNAMED|UNKNOWN|UNASSIGNED|NOT ASSIGNED|NOT AVAILABLE|UNAVAILABLE|UNADDRESSED|NONE|VARIOUS|MULTIPLE|PENDING|TBD|TBA|N A|NA|NULL|UNK|ADDRESS|PO BOX|P O BOX|TEST|REDACTED|X+)\b/.test(
      line.replaceAll('.', ''),
    )
  )
    throw invalid;
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = marker.exec(line)?.[1] ?? null;
  const words = line.replace(marker, '').split(' ');
  const number = words.shift();
  const dirs = /^(N|S|W|E|NE|NW|SE|SW)$/;
  const pre = dirs.test(words[0]) ? words.shift() : null;
  const post = dirs.test(words.at(-1)) ? words.pop() : null;
  const last = words.at(-1);
  const suffixes =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pkwy Pl Plz Rd St Ter Trl Way'.split(
      ' ',
    );
  const suffix =
    {
      AVENUE: 'Ave',
      BOULEVARD: 'Blvd',
      CIRCLE: 'Cir',
      COURT: 'Ct',
      DRIVE: 'Dr',
      HIGHWAY: 'Hwy',
      LANE: 'Ln',
      PARKWAY: 'Pkwy',
      PLACE: 'Pl',
      PLAZA: 'Plz',
      ROAD: 'Rd',
      STREET: 'St',
      TERRACE: 'Ter',
      TRAIL: 'Trl',
    }[last] || suffixes.find((s) => s.toUpperCase() === last);
  if (suffix) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:PARCEL|LOT|BLDG|UNIT|TRLR|APT|STE|SUITE|SPACE|BOX|N|S|W|E|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (unit && /^0+$/.test(unit))
  )
    throw invalid;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    county_name: 'Valencia',
    state_code: 'NM',
    country_code: 'US',
  };
}

function parcel(ctx, archive) {
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const id = archive.request_identifier ?? /^UPC='(\d{19})'$/.exec(where)?.[1];
  if (
    !valid(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  const req = request(id),
    data = evidence(ctx, 'parcel', req);
  if (!exact(data, id)) throw invalid;
  const row = data.features[0],
    a = row.attributes;
  const site = address(a.Situs);
  function text(value) {
    if (value !== null && typeof value !== 'string') throw invalid;
    return value?.trim() || null;
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(a.LegalSumma),
  };
  if (text(a.Subdivisio)) property.subdivision = text(a.Subdivisio);
  const location = {
    lot: text(a.Lot),
    block: text(a.Block),
    township: null,
    range: null,
    section: null,
  };
  return {
    id,
    a,
    site,
    property,
    location,
    data,
    row,
    file: {
      name: 'Valencia County Assessor parcel ' + id,
      original_url: href(req),
      file_format: null,
    },
  };
}
async function writeParcel(
  ctx,
  { property, location, site, file },
  entity,
  link,
) {
  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  trace('UPC', 'property', 'parcel_identifier');
  if (property.subdivision) trace('Subdivisio', 'property', 'subdivision');
  if (property.property_legal_description_text)
    trace('LegalSumma', 'property', 'property_legal_description_text');
  for (const [k, f] of [
    ['Lot', 'lot'],
    ['Block', 'block'],
  ])
    if (location[f]) trace(k, 'location', f);
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
  ])
    if (site[field]) trace('Situs', 'normalized_address', field);
  await entity('property', property);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );
  if (location.lot || location.block)
    await link(
      'property_has_location',
      'property',
      await entity('location', location),
    );
  await link('property_has_file', 'property', await entity('file', file));
  return trace;
}
function verify(ctx, archive) {
  const record = parcel(ctx, archive);
  const { data, row } = record;
  const rings = row.geometry?.rings;
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !Array.isArray(rings) ||
    !rings.length
  )
    throw invalid;
  record.polygons = rings.map((ring) => {
    if (!Array.isArray(ring) || ring.length < 4) throw invalid;
    const polygon = ring.map((pair) => {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        !pair.every(Number.isFinite)
      )
        throw invalid;
      const [longitude, latitude] = pair;
      if (
        longitude < -107.3 ||
        longitude > -106.3 ||
        latitude < 34.3 ||
        latitude > 35.1
      )
        throw invalid;
      return { longitude, latitude };
    });
    // ArcGIS exterior rings run clockwise. The schema cannot represent holes.
    if (
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1] ||
      ring
        .slice(1)
        .reduce((s, [x, y], i) => s + (x - ring[i][0]) * (y + ring[i][1]), 0) <=
        0
    )
      throw invalid;
    return polygon;
  });
  return record;
}
async function write(ctx, record, entity, link) {
  const trace = await writeParcel(ctx, record, entity, link);
  trace('UPC', 'parcel', 'parcel_identifier');
  const parcelName = await entity('parcel', { parcel_identifier: record.id });
  await link('property_has_parcel', 'property', parcelName);
  for (const [index, polygon] of record.polygons.entries()) {
    const name = 'geometry_' + index;
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', index], {
      entity: name,
      class: 'geometry',
      field: 'polygon',
    });
    await link(
      'parcel_has_geometry',
      parcelName,
      await entity('geometry', { polygon }, 'parcel', name),
    );
  }
}
