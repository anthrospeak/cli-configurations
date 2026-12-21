const required = ['parcels'];
const valid = (id) => typeof id === 'string' && /^(?!0{12})\d{12}$/.test(id);
// Wright County GIS. Omit owner, taxpayer and mailing fields. MapIt provides
// no verified parcel-level allocation for transaction prices.
const layers = {
  parcels: [
    'Parcels_Wright_County/FeatureServer/0',
    'PID',
    'PID,County,County_Code,SYS_DATE,PHYSADDR,PHYSCITY,PHYSZIP,TDTDNM,LEGAL,PLDESC,APTOWN,APRANG,BLOCKNBR,LOTNBR,TPCLS1_DSC,PAR_LUC,YR_BUILT,CalculatedArea,TPYEAR,ASMT_YR,EMV,HMST_DSC1,SALE_DATE',
  ],
};
function request(name, id) {
  const [path, key, fields] = layers[name];
  return {
    url: 'https://services2.arcgis.com/CiQCvRGImIxsaFnM/arcgis/rest/services/' + path + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(name === 'parcels')],
      ...(name === 'parcels'
        ? { outSR: ['4326'], resultRecordCount: ['2'] }
        : { orderByFields: ['SALEDT ASC,INSTRTYP ASC'] }),
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (!valid(id) || data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features))
    return false;
  const [, key, fields] = layers[name];
  if (name === 'parcels' && data.features.length !== 1) return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.[key] === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join() &&
      (name !== 'parcels' || (a.County_Code === '27171' && a.County === 'WRIGHT_COUNTY'))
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
      !/^(?:MN |US |STATE |COUNTY |UNITED STATES )?(?:HWY|HIGHWAY|ROAD|RD|ROUTE|RT|RTE) \d+[A-Z]?$/.test(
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
      /^(?:MN |US |STATE |COUNTY |UNITED STATES )?(?:HWY|HIGHWAY|ROAD|RD|ROUTE|RT|RTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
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
          p[0] < -94.4 ||
          p[0] > -93.4 ||
          p[1] < 44.9 ||
          p[1] > 45.7,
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

function siteAddress(a) {
  const street = a.PHYSADDR,
    city = clean(a.PHYSCITY).replaceAll('.', '');
  if (
    typeof street !== 'string' ||
    /[\r\n]/.test(street.trim()) ||
    typeof a.PHYSCITY !== 'string' ||
    !city ||
    !Number.isInteger(a.PHYSZIP) ||
    !/^5[56]\d{3}$/.test(String(a.PHYSZIP))
  )
    throw invalid;
  const marker = /(?:^| )(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const line = clean(street),
    unit = marker.exec(line)?.[1] || '';
  if (/\b(?:HIGHWAY|HWY|ROUTE|RT|RTE) #/.test(line)) throw invalid;
  // A platted subdivision can itself end in UNIT 1. Remove only the
  // exact, separately reported plat at the start of the PLSS description.
  const plat = clean(a.PLDESC);
  let remainder = clean(a.LEGAL).replace(/^SECT-\d+ TWP-\d+ RANGE-\d+ /, '');
  if (plat && (remainder === plat || remainder.startsWith(plat + ' ')))
    remainder = remainder.slice(plat.length);
  for (const m of remainder.matchAll(/\b(?:UNIT|APT|SUITE)[ -]+(?:NO\.? )?#?([A-Z0-9-]+)\b/g))
    if (m[1] !== unit) throw invalid;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : '';
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : '';
  const type = words.length > 1 && suffix(words.at(-1)) ? words.pop() : '';
  const municipality = clean(a.TDTDNM).replaceAll('.', '');
  if (municipality && (!/^[A-Z][A-Z '-]+$/.test(municipality) || placeholder.test(municipality)))
    throw invalid;
  // County_Code 27171 is checked on every record, independently of the postal community.
  return {
    ...address(number, pre, words.join(' '), type, post, unit, city, String(a.PHYSZIP), 'MN'),
    county_name: 'Wright',
    municipality_name: municipality || null,
  };
}
function calendar(text) {
  const m = typeof text === 'string' && /^(\d\d)-([A-Z]{3})-(\d{4})$/.exec(text);
  if (!m) throw invalid;
  const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(m[2]) + 1;
  const iso = m[3] + '-' + String(month).padStart(2, '0') + '-' + m[1];
  if (
    !month ||
    !Number.isFinite(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso ||
    iso < '1800-01-01'
  )
    throw invalid;
  return iso;
}
function parcelRecord(ctx, id) {
  if (!valid(id) || (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id))
    throw invalid;
  const req = request('parcels', id),
    data = evidence(ctx, 'parcels', req);
  if (!exact('parcels', data, id)) throw invalid;
  const a = data.features[0].attributes;
  if (
    [a.PHYSADDR, a.PHYSCITY, a.LEGAL, a.PLDESC, a.TDTDNM, a.BLOCKNBR, a.PAR_LUC, a.TPCLS1_DSC].some(
      (v) => v !== null && typeof v !== 'string',
    )
  )
    throw invalid;
  if (!clean(a.PHYSADDR)) return { skip: 'NO_SITUS' };
  const site = siteAddress(a),
    asOf = calendar(a.SYS_DATE);
  if (Date.parse(asOf) > Date.now()) throw invalid;
  const polygons = boundaries(data),
    point = polygons && interior(polygons[0]);
  if (!point) throw invalid;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: a.LEGAL?.trim() || null,
  };
  if (clean(a.PLDESC) && !/^UNPLATTED\b/.test(clean(a.PLDESC)))
    property.subdivision = a.PLDESC.trim();
  if (a.YR_BUILT != null && a.YR_BUILT !== 0) {
    if (!Number.isInteger(a.YR_BUILT) || a.YR_BUILT < 1700 || a.YR_BUILT > Number(asOf.slice(0, 4)))
      throw invalid;
    property.property_structure_built_year = a.YR_BUILT;
  }
  if (/\bRESIDENTIAL SINGLE UNIT$/.test(clean(a.TPCLS1_DSC)))
    property.property_usage_type = 'Residential';
  if (clean(a.PAR_LUC) === 'TOWNHOUSE') property.structure_form = 'TownhouseRowhouse';
  const plss = /^SECT-(\d{1,2}) TWP-(\d{1,3}) RANGE-(\d{1,3})\b/.exec(clean(a.LEGAL));
  function component(n, text) {
    if (n != null && (!Number.isSafeInteger(n) || n < 0)) throw invalid;
    if (text && n > 0 && Number(text) !== n) throw invalid;
    return text || (n > 0 ? String(n) : null);
  }
  const location = {
    ...point,
    lot: component(a.LOTNBR),
    block: a.BLOCKNBR?.trim() || null,
    section: plss?.[1] || null,
    township: component(a.APTOWN, plss?.[2]),
    range: component(a.APRANG, plss?.[3]),
  };
  const file = { name: 'Wright County parcel ' + id, original_url: href(req) };
  return { a, site, property, location, file, polygons, asOf };
}
function trace(ctx, entity, value, fields) {
  for (const [field, key] of Object.entries(fields)) {
    if (value[field] != null)
      ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  }
}
async function writeParcel(ctx, { site, property, location, file, a }, entity, link) {
  trace(ctx, 'normalized_address', site, {
    street_number: 'PHYSADDR',
    street_name: 'PHYSADDR',
    street_pre_directional_text: 'PHYSADDR',
    street_post_directional_text: 'PHYSADDR',
    street_suffix_type: 'PHYSADDR',
    unit_identifier: 'PHYSADDR',
    route_number: 'PHYSADDR',
    city_name: 'PHYSCITY',
    postal_code: 'PHYSZIP',
    municipality_name: 'TDTDNM',
    state_code: 'County_Code',
    county_name: 'County',
  });
  trace(ctx, 'property', property, {
    parcel_identifier: 'PID',
    property_legal_description_text: 'LEGAL',
    subdivision: 'PLDESC',
    property_structure_built_year: 'YR_BUILT',
    property_usage_type: 'TPCLS1_DSC',
    structure_form: 'PAR_LUC',
  });
  trace(ctx, 'location', location, {
    lot: 'LOTNBR',
    block: 'BLOCKNBR',
    section: 'LEGAL',
    township: a.APTOWN > 0 ? 'APTOWN' : 'LEGAL',
    range: a.APRANG > 0 ? 'APRANG' : 'LEGAL',
  });
  for (const field of ['latitude', 'longitude'])
    ctx.map('parcels', ['features', 0, 'geometry', 'rings', 0], {
      entity: 'location',
      field,
    });
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link('property_has_location', 'property', await entity('location', location));
  await link('property_has_file', 'property', await entity('file', file));
}
// TPYEAR is the pay year. EMV is the total estimated market value,
// not a payable tax or the tax capacity.
function assessment(a, asOf) {
  if (a.EMV == null || a.EMV === 0) return null;
  if (
    !Number.isSafeInteger(a.EMV) ||
    a.EMV < 0 ||
    !Number.isInteger(a.TPYEAR) ||
    a.TPYEAR < 1900 ||
    a.TPYEAR > Number(asOf.slice(0, 4)) + 1 ||
    a.ASMT_YR !== a.TPYEAR - 1
  )
    throw invalid;
  return {
    tax_year: a.TPYEAR,
    property_market_value_amount: a.EMV,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
}
async function writeTax(ctx, { tax }, entity, link) {
  if (!tax) return;
  trace(ctx, 'tax', tax, { tax_year: 'TPYEAR', property_market_value_amount: 'EMV' });
  await link('property_has_tax', 'property', await entity('tax', tax));
}
async function writeBoundary(ctx, { a, polygons, size }, entity, link) {
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  trace('PID', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.PID }),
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
      trace('CalculatedArea', 'lot', field);
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_size_acre: size,
        lot_area_sqft: Math.round(size * 43560),
        lot_type: size > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    archive.request_identifier ?? /^PID='([0-9-]+)'$/.exec(where)?.[1],
  );
  if (record.skip) return record;
  record.tax = assessment(record.a, record.asOf);

  const size = record.a.CalculatedArea;
  if (
    size != null &&
    (!Number.isFinite(size) ||
      !Number.isSafeInteger(Math.round(size * 43560)) ||
      Math.round(size * 43560) < 1)
  )
    throw invalid;
  record.size = size;
  if (record.a.SALE_DATE != null) {
    record.date = calendar(record.a.SALE_DATE);
    if (record.date > record.asOf) throw invalid;
  }
  return record;
}
async function write(ctx, record, entity, link) {
  await writeParcel(ctx, record, entity, link);
  await writeBoundary(ctx, record, entity, link);
  await writeTax(ctx, record, entity, link);
  if (record.date) {
    const sale = { ownership_transfer_date: record.date };
    trace(ctx, 'sales_history', sale, { ownership_transfer_date: 'SALE_DATE' });
    await link('property_has_sales_history', 'property', await entity('sales_history', sale));
  }
}
