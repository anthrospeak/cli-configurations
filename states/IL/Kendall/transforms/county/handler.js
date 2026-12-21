const required = ['parcels'];
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const placeholder =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => placeholder.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:IL |US |ILLINOIS )?(?:HWY|HIGHWAY|ROUTE|RT|RTE) \d+[A-Z]?$/.test(
        name,
      )) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalid;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:IL |US |ILLINOIS )?(?:HWY|HIGHWAY|ROUTE|RT|RTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(street, csz) {
  if (typeof street !== 'string' || /[\r\n]/.test(street.trim())) throw invalid;
  const place =
    csz == null
      ? null
      : /^([A-Z][A-Z '-]+),? IL (\d{5}(?:-\d{4})?)$/.exec(clean(csz));
  if (
    csz != null &&
    (!place || typeof csz !== 'string' || /^0{5}/.test(place[2]))
  )
    throw invalid;
  const marker =
    /(?:^| )(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const line = clean(street),
    unit = marker.exec(line)?.[1] || '';
  if (/\b(?:HIGHWAY|HWY|ROUTE|RT|RTE) #/.test(line)) throw invalid;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : '';
  const post =
    words.length > 2 && direction.test(words.at(-1)) ? words.pop() : '';
  const type = words.length > 1 && suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit,
      place?.[1] || '',
      place?.[2] || '',
      'IL',
    ),
    county_name: 'Kendall',
  };
}
function traceAddress(ctx, source, street, site) {
  for (const field of [
    'street_name',
    'street_number',
    'street_suffix_type',
    'unit_identifier',
    'street_pre_directional_text',
    'street_post_directional_text',
    'route_number',
  ])
    if (site[field])
      ctx.map(source, ['features', 0, 'attributes', street], {
        entity: 'normalized_address',
        field,
      });
  if (site.city_name)
    for (const field of [
      'city_name',
      'state_code',
      'postal_code',
      'plus_four_postal_code',
    ])
      if (site[field])
        ctx.map(source, ['features', 0, 'attributes', 'site_csz'], {
          entity: 'normalized_address',
          field,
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
const valid = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);
const layers = {
  parcels: [
    'Current_Cadastral_Features/FeatureServer/1',
    'pin',
    'pin,pin_dashless,site_address,site_csz,legal,zoning,gross_acres,gis_acres,total_assessed,non_farm_land,farm_land,non_farm_building,farm_building,tax_billed',
  ],
};
function request(name, id) {
  const [path, key, fields] = layers[name];
  return {
    url:
      'https://maps.co.kendall.il.us/server/rest/services/Hosted/' +
      path +
      '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(name === 'parcels')],
      ...(name === 'parcels'
        ? { outSR: ['4326'], resultRecordCount: ['2'] }
        : { orderByFields: ['sale_date ASC,document_number ASC'] }),
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features)
  )
    return false;
  const [, key, fields] = layers[name];
  if (name === 'parcels' && data.features.length !== 1) return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.[key] === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join() &&
      (name !== 'parcels' || a.pin_dashless === id.replaceAll('-', ''))
    );
  });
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
          p[0] < -88.7 ||
          p[0] > -88.2 ||
          p[1] < 41.4 ||
          p[1] > 41.8,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null;
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
    if (area <= 0) return null;
    polygons.push(
      ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    );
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
          ((b.longitude - a.longitude) * (latitude - a.latitude)) /
            (b.latitude - a.latitude),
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

function parcelRecord(ctx, id) {
  if (
    !valid(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  const req = request('parcels', id),
    data = evidence(ctx, 'parcels', req);
  if (!exact('parcels', data, id)) throw invalid;
  const a = data.features[0].attributes;
  if (a.site_address === null || a.site_address === '')
    return { skip: 'NO_SITUS' };
  const site = siteAddress(a.site_address, a.site_csz);
  const polygons = boundaries(data),
    point = polygons && interior(polygons[0]);
  if (!point) throw invalid;
  if ([a.legal, a.zoning].some((v) => v !== null && typeof v !== 'string'))
    throw invalid;
  const legal = a.legal?.trim() || null;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  if (a.zoning?.trim()) property.zoning = a.zoning.trim();
  const location = {
    ...point,
    lot: /^LOT\s+([A-Z0-9-]+)(?:\s|$)/i.exec(legal || '')?.[1] || null,
    block: null,
    section: null,
    range: null,
    township: null,
  };
  const file = { name: 'Kendall County parcel ' + id, original_url: href(req) };
  return { a, site, property, location, file, polygons };
}
async function writeParcel(
  ctx,
  { site, property, location, file },
  entity,
  link,
) {
  traceAddress(ctx, 'parcels', 'site_address', site);
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  trace('pin', 'property', 'parcel_identifier');
  if (property.property_legal_description_text)
    trace('legal', 'property', 'property_legal_description_text');
  if (property.zoning) trace('zoning', 'property', 'zoning');
  if (location.lot) trace('legal', 'location', 'lot');
  for (const field of ['latitude', 'longitude'])
    ctx.map('parcels', ['features', 0, 'geometry', 'rings', 0], {
      entity: 'location',
      field,
    });
  await entity('property', property);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );
  await link(
    'property_has_location',
    'property',
    await entity('location', location),
  );
  await link('property_has_file', 'property', await entity('file', file));
}

// The cadastral feed carries the latest assessment without a roll year.
// Null components are not evidence of zero. Only emit breakdowns when
// the observed components reconcile with the source total.
function assessment(a) {
  const fields = [
    'farm_land',
    'non_farm_land',
    'farm_building',
    'non_farm_building',
  ];
  for (const k of [...fields, 'total_assessed'])
    if (a[k] !== null && (!Number.isSafeInteger(a[k]) || a[k] < 0))
      throw invalid;
  if (
    a.tax_billed !== null &&
    (!Number.isFinite(a.tax_billed) || a.tax_billed < 0)
  )
    throw invalid;
  if (a.total_assessed === null && a.tax_billed === null) return null;
  const tax = {
    tax_year: null,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (a.total_assessed !== null)
    tax.property_assessed_value_amount = a.total_assessed;
  if (a.tax_billed !== null) tax.yearly_tax_amount = a.tax_billed;
  const sum = (keys) => keys.reduce((s, k) => s + (a[k] ?? 0), 0);
  if (fields.some((k) => a[k] !== null) && a.total_assessed !== null) {
    if (sum(fields) !== a.total_assessed) throw invalid;
    for (const kind of ['land', 'building']) {
      const keys = fields.filter((k) => k.endsWith(kind));
      if (keys.some((k) => a[k] !== null))
        tax['property_' + kind + '_amount'] = sum(keys);
    }
  }
  return tax;
}
async function writeTax(ctx, { a, tax }, entity, link) {
  if (!tax) return;
  const trace = (key, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], {
      entity: 'tax',
      field,
    });
  if (a.total_assessed !== null)
    trace('total_assessed', 'property_assessed_value_amount');
  if (a.tax_billed !== null) trace('tax_billed', 'yearly_tax_amount');
  for (const kind of ['land', 'building'])
    for (const prefix of ['farm_', 'non_farm_']) {
      const field = 'property_' + kind + '_amount';
      if (tax[field] != null && a[prefix + kind] !== null)
        trace(prefix + kind, field);
    }
  await link('property_has_tax', 'property', await entity('tax', tax));
}

async function writeBoundary(ctx, { a, polygons, size }, entity, link) {
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  trace('pin', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.pin }),
  );
  for (const [i, polygon] of polygons.entries()) {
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
  if (size != null) {
    for (const field of ['lot_type', 'lot_size_acre', 'lot_area_sqft'])
      trace(a.gross_acres > 0 ? 'gross_acres' : 'gis_acres', 'lot', field);
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_size_acre: size,
        lot_area_sqft: Math.round(size * 43560),
        lot_type:
          size > 0.25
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
}

function verify(ctx, archive) {
  // parcel_id can leave the CLI request_identifier null.
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const record = parcelRecord(
    ctx,
    archive.request_identifier ?? /^pin='([0-9-]+)'$/.exec(where)?.[1],
  );
  if (record.skip) return record;
  record.tax = assessment(record.a);
  const { gross_acres, gis_acres } = record.a;
  if (
    [gross_acres, gis_acres].some(
      (v) => v != null && (!Number.isFinite(v) || v < 0),
    )
  )
    throw invalid;
  record.size = gross_acres > 0 ? gross_acres : gis_acres;
  if (
    record.size != null &&
    (!Number.isSafeInteger(Math.round(record.size * 43560)) ||
      Math.round(record.size * 43560) < 1)
  )
    throw invalid;

  return record;
}
async function write(ctx, record, entity, link) {
  await writeParcel(ctx, record, entity, link);
  await writeTax(ctx, record, entity, link);
  await writeBoundary(ctx, record, entity, link);
}
