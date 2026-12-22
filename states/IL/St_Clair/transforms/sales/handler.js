const layers = { sales: 'Parcel_sales/MapServer/1' };
const fields =
  'parcel_number,document_number,date_of_sale,sale_type,house_number,house_number_suffix,prefix_directional,street_name,street_suffix,post_directional,address_city,state,zip_code,zip_plus_four,legal,subdivision,year_built';

const valid = (id) => typeof id === 'string' && /^(?!0{11}$)\d{11}$/.test(id);
function request(name, id) {
  return {
    method: 'GET',
    url:
      'https://arcgispublicmap.co.st-clair.il.us/server/rest/services/' + layers[name] + '/query',
    multiValueQueryString: {
      where: ["parcel_number='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      orderByFields: ['date_of_sale ASC,document_number ASC'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (!valid(id) || data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features))
    return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.parcel_number === id && Object.keys(a).sort().join() === fields.split(',').sort().join()
    );
  });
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
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

function pin(c) {
  return /^parcel_number='(\d{11})'$/.exec(c?.request?.multiValueQueryString?.where?.[0])?.[1];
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
// ArcGIS outer rings are clockwise. Do not publish holes as standalone parcels.
function boundaries(data, i) {
  const rings = data.features[i].geometry?.rings;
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
          p[0] < -90.4 ||
          p[0] > -89.5 ||
          p[1] < 38.1 ||
          p[1] > 38.9,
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

function clean(value) {
  if (value == null) return '';
  if (typeof value !== 'string') throw invalid;
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}
function site(number, pre, name, type, post, unit, city, state, zip, extra) {
  const suffix =
    'Aly Ave Blvd Bnd Br Brg Cir Crk Crst Ct Cv Dr Gln Grv Hts Hl Hls Hwy Ln Lndg Loop Mnr Park Pass Path Pike Pkwy Pl Plz Pt Rd Rdg Run Sq St Ter Trce Trl Vis Vw Walk Way Xing'
      .split(' ')
      .find((x) => x.toUpperCase() === type);
  const route = /^(?:(?:STATE|IL|US) )?(?:ROUTE|RT|RTE|HIGHWAY|HWY) (\d+[A-Z]?)$/.exec(name);
  const bad =
    /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|REDACTED|NOT ASSIGNED|NO ADDRESS|NO NAME|VACANT|VARIOUS|PENDING|MULTIPLE|UNDETERMINED|N A|NA|X+)\b/;
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:P ?O BOX|APT|SUITE|STE|UNIT|LOT|BLDG|N|S|E|W|NE|NW|SE|SW)\b/.test(
      name.replaceAll('.', ''),
    ) ||
    [name, city, unit].some((x) => bad.test(x.replaceAll('.', ''))) ||
    [pre, post].some((x) => x && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(x)) ||
    (type && !suffix) ||
    (!type && !route && name !== 'BROADWAY') ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    state !== 'IL' ||
    !/^62\d{3}$/.test(zip) ||
    (extra && !/^\d{4}$/.test(extra))
  )
    throw invalid;
  return {
    county_name: 'St. Clair',
    country_code: 'US',
    state_code: state,
    city_name: city,
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    postal_code: zip,
    plus_four_postal_code: extra && extra !== '0000' ? extra : null,
    route_number: route?.[1] || null,
  };
}

function situs(a) {
  if (a.house_number == null) return null;
  if (!Number.isSafeInteger(a.house_number) || !Number.isSafeInteger(a.zip_code)) throw invalid;
  const suffix = clean(a.house_number_suffix);
  if (suffix && !/^[A-Z]$/.test(suffix)) throw invalid;
  return site(
    String(a.house_number) + suffix,
    clean(a.prefix_directional),
    clean(a.street_name),
    clean(a.street_suffix),
    clean(a.post_directional),
    '',
    clean(a.address_city),
    clean(a.state),
    String(a.zip_code),
    clean(a.zip_plus_four),
  );
}
function documents(data) {
  const docs = new Set();
  for (const { attributes: a } of data.features) {
    const doc = a.document_number;
    if (typeof doc !== 'string' || !/^[A-Za-z0-9-]+$/.test(doc) || docs.has(doc)) return null;
    docs.add(doc);
  }
  return docs;
}

function assembled(archive, c, id) {
  const m = archive.assembly,
    p = c.provenance,
    s = m?.sources?.[0];
  if (
    m?.dataset !== 'sales' ||
    m.assembler !== 'by_document' ||
    m.record_key !== archive.request_identifier ||
    !Array.isArray(m.sources) ||
    m.sources.length !== 1 ||
    s?.source_id !== 'transfers' ||
    !p ||
    p.source_id !== s.source_id ||
    p.original_name !== c.name ||
    p.input_key !== s.key ||
    typeof s.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(s.sha256) ||
    p.input_sha256 !== s.sha256 ||
    !sameRequest(p.original_request, request(c.name, id))
  )
    throw invalid;
}

function verify(ctx, archive, c) {
  const id = pin(c);
  if (!valid(id) || (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id))
    throw invalid;
  const req = request(c.name, id),
    data = evidence(ctx, c.name, req);
  if (!exact(c.name, data, id)) throw invalid;
  const key = archive.request_identifier;

  assembled(archive, c, id);
  const docs = documents(data);
  if (!docs) throw invalid;
  if (!docs.size && key === id) return { skip: 'NO_SALE' };
  const i = data.features.findIndex((f) => key === id + '_' + f.attributes.document_number);
  if (i < 0) throw invalid;

  const a = data.features[i].attributes;
  const addr = situs(a);
  if (!addr) return { skip: 'NO_NUMBERED_SITUS' };
  const polygons = boundaries(data, i),
    point = polygons && interior(polygons[0]);
  if (!point) throw invalid;
  const property = { parcel_identifier: id, property_type: 'LandParcel' };

  const t = a.date_of_sale;
  if (
    !Number.isSafeInteger(t) ||
    t % 86400000 ||
    t < Date.UTC(1800, 0, 1) ||
    t > Date.now() ||
    (a.sale_type != null &&
      (typeof a.sale_type !== 'string' || !/^[A-Za-z0-9 -]{1,32}$/.test(a.sale_type)))
  )
    throw invalid;
  // Deed codes are not sale motivation. Price allocation is unknown.
  const sale = { ownership_transfer_date: new Date(t).toISOString().slice(0, 10) };
  const label = ['sale', a.document_number, a.sale_type].filter(Boolean).join(' ');
  if (a.year_built != null && a.year_built !== 0) {
    if (
      !Number.isInteger(a.year_built) ||
      a.year_built < 1700 ||
      a.year_built > new Date().getUTCFullYear()
    )
      throw invalid;
    property.property_structure_built_year = a.year_built;
  }
  const lines = [a.legal],
    sub = a.subdivision;

  if ([...lines, sub].some((x) => x != null && typeof x !== 'string')) throw invalid;
  const legal = lines
    .map((x) => x?.trim())
    .filter(Boolean)
    .join(' ');
  property.property_legal_description_text = legal || null;
  const section = /\bTWP SEC (\d{1,2})\b/i.exec(legal)?.[1];
  const grid = /\bSUBL\/TWP-(\d+[NS])-BLK\/RG-(\d+[EW])\b/i.exec(legal);
  if (sub?.trim() && !/\bTWP SEC\b/i.test(sub)) property.subdivision = sub.trim();
  const location = {
    ...point,
    section: section || null,
    township: grid?.[1] || null,
    range: grid?.[2] || null,
    block: null,
    lot: property.subdivision ? /\bLOT\/SEC-([A-Z0-9]+)(?:\s|$)/i.exec(legal)?.[1] || null : null,
  };
  const file = { name: 'St. Clair County ' + label + ' ' + id, original_url: href(req) };
  return { a, i, addr, property, location, file, polygons, sale };
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures)) return ctx.block('UNSUPPORTED_ARCHIVE');
  const [c] = archive.captures;
  if (archive.captures.length !== 1 || !Object.keys(layers).includes(c?.name))
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.[c.name]) return ctx.block('EMBED_CAPTURES_REQUIRED');
  let r;
  try {
    r = verify(ctx, archive, c);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    if (e === transient) return ctx.retry('SOURCE_TEMPORARY');
    throw e;
  }
  if (r.skip) return ctx.skip(r.skip);
  const trace = (k, entity, field) =>
    ctx.map(c.name, ['features', r.i, 'attributes', k], { entity, field });
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  await ctx.writeJson('source_http_request', c.request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    ctx.input.capture_documents[c.name],
  );
  async function entity(type, value, name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, 'source_http_request');
    return name;
  }
  trace('parcel_number', 'property', 'parcel_identifier');
  const addressFields = {
    street_name: 'street_name',
    street_number: 'house_number',
    street_pre_directional_text: 'prefix_directional',
    street_post_directional_text: 'post_directional',
    route_number: 'street_name',
    street_suffix_type: 'street_suffix',
    city_name: 'address_city',
    state_code: 'state',
    postal_code: 'zip_code',
    plus_four_postal_code: 'zip_plus_four',
  };
  for (const [field, key] of Object.entries(addressFields))
    if (r.addr[field] != null) trace(key, 'normalized_address', field);
  for (const [key, value] of Object.entries(r.a)) {
    if (!value) continue;
    if (/^legal\d?$/.test(key)) {
      trace(key, 'property', 'property_legal_description_text');
      for (const field of ['section', 'township', 'range', 'lot'])
        if (r.location[field]) trace(key, 'location', field);
    }
    if ((key === 'subdiv' || key === 'subdivision') && r.property.subdivision)
      trace(key, 'property', 'subdivision');
  }
  for (const field of ['latitude', 'longitude'])
    ctx.map(c.name, ['features', r.i, 'geometry', 'rings', 0], { entity: 'location', field });
  await entity('property', r.property);
  await link('property_has_address', 'property', await entity('normalized_address', r.addr));
  await link('property_has_location', 'property', await entity('location', r.location));
  await link('property_has_file', 'property', await entity('file', r.file));
  if (r.a.house_number_suffix) trace('house_number_suffix', 'normalized_address', 'street_number');
  if (r.property.property_structure_built_year)
    trace('year_built', 'property', 'property_structure_built_year');
  trace('document_number', 'file', 'name');
  if (r.a.sale_type) trace('sale_type', 'file', 'name');
  trace('date_of_sale', 'sales_history', 'ownership_transfer_date');
  await link('property_has_sales_history', 'property', await entity('sales_history', r.sale));
  await link('sales_history_has_file', 'sales_history', 'file');
}
