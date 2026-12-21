const layers = { parcel: 'SCC_parcel_map_data/MapServer/29' };
const fields =
  'parcel_number,parcelid,sitenum,sitepref,sitename,sitetype,sitesuff,siteunit,sitecity,sitest,sitezip,siteadr1,siteadr2,legal1,legal2,legal3,legal4,subdiv,paryear,landval,bldgval,farmhome,farmland,farmdwel,farmbldg,totamt,acreage';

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
    data.features.length > 1
  )
    return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.parcel_number === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join() &&
      a.parcelid === id.replace(/^(..)(..)(.)(...)(...)$/, '$1-$2.$3-$4-$5')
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
  const [number, pre, name, type, post, unit, city, state, zip, line, place] = [
    a.sitenum,
    a.sitepref,
    a.sitename,
    a.sitetype,
    a.sitesuff,
    a.siteunit,
    a.sitecity,
    a.sitest,
    a.sitezip,
    a.siteadr1,
    a.siteadr2,
  ].map(clean);
  if (!number && !/^\d/.test(line)) return null;
  const street = [number, pre, name, type, post].filter(Boolean).join(' ');
  const full = unit
    ? [street + ' ' + unit, street + ' #' + unit, street + ' UNIT ' + unit, street + ' APT ' + unit]
    : [street];
  // The county display line can be truncated at 25 characters.
  if (line && !full.some((x) => line === x || (x.length > 25 && x.slice(0, 25).trim() === line)))
    throw invalid;
  const postal = zip.replace(/^(\d{5})-(\d{4})$/, '$1$2');
  const locality = city + ', ' + state + ' ' + postal.slice(0, 5);
  if (
    place &&
    place !== locality &&
    place !== locality.slice(0, 25).trim() &&
    !(postal.length === 9 && place === locality + '-' + postal.slice(5))
  )
    throw invalid;
  return site(
    number,
    pre,
    name,
    type,
    post,
    unit,
    city,
    state,
    postal.slice(0, 5),
    postal.slice(5),
  );
}

// Reconcile the six roll components before emitting a breakdown. Farmhome
// has no published classification here, so don't allocate it if nonzero.
function assessment(a) {
  const fields = ['landval', 'bldgval', 'farmhome', 'farmland', 'farmdwel', 'farmbldg'];
  if (
    [...fields, 'totamt'].some((k) => a[k] !== null && (!Number.isSafeInteger(a[k]) || a[k] < 0)) ||
    !Number.isInteger(a.paryear) ||
    a.paryear < 1900 ||
    a.paryear > new Date().getUTCFullYear() + 1
  )
    throw invalid;
  if (a.totamt === null) return null;
  const tax = {
    tax_year: a.paryear,
    property_assessed_value_amount: a.totamt,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (fields.every((k) => a[k] != null)) {
    if (fields.reduce((sum, k) => sum + a[k], 0) !== a.totamt) throw invalid;
    if (a.farmhome === 0) {
      tax.property_land_amount = a.landval + a.farmland;
      tax.property_building_amount = a.bldgval + a.farmdwel + a.farmbldg;
    }
  }
  return tax;
}

function verify(ctx, archive, c) {
  const id = pin(c);
  if (!valid(id) || (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id))
    throw invalid;
  const req = request(c.name, id),
    data = evidence(ctx, c.name, req);
  if (!exact(c.name, data, id)) throw invalid;
  const key = archive.request_identifier;
  if (archive.assembly || (key != null && key !== id)) throw invalid;
  if (!data.features.length) return { skip: 'NO_PARCEL' };
  const i = 0;
  const a = data.features[i].attributes;
  const addr = situs(a);
  if (!addr) return { skip: 'NO_NUMBERED_SITUS' };
  const polygons = boundaries(data, i),
    point = polygons && interior(polygons[0]);
  if (!point) throw invalid;
  const property = { parcel_identifier: id, property_type: 'LandParcel' };

  const tax = assessment(a);
  const label = 'assessment ' + a.paryear;
  const lines = [a.legal1, a.legal2, a.legal3, a.legal4],
    sub = a.subdiv;
  if (
    a.acreage != null &&
    (!Number.isFinite(a.acreage) ||
      a.acreage < 0 ||
      !Number.isSafeInteger(Math.round(a.acreage * 43560)))
  )
    throw invalid;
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
  return { a, i, addr, property, location, file, polygons, tax };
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
    street_name: 'sitename',
    street_number: 'sitenum',
    street_pre_directional_text: 'sitepref',
    street_post_directional_text: 'sitesuff',
    route_number: 'sitename',
    street_suffix_type: 'sitetype',
    unit_identifier: 'siteunit',
    city_name: 'sitecity',
    state_code: 'sitest',
    postal_code: 'sitezip',
    plus_four_postal_code: 'sitezip',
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
  if (r.tax) {
    trace('paryear', 'tax', 'tax_year');
    trace('totamt', 'tax', 'property_assessed_value_amount');
    if (r.tax.property_building_amount != null) {
      for (const k of ['landval', 'farmland']) trace(k, 'tax', 'property_land_amount');
      for (const k of ['bldgval', 'farmdwel', 'farmbldg'])
        trace(k, 'tax', 'property_building_amount');
    }
    await link('property_has_tax', 'property', await entity('tax', r.tax));
  }
  await writeBoundary(ctx, r, entity, link);
}
async function writeBoundary(ctx, { a, polygons }, entity, link) {
  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  trace('parcel_number', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.parcel_number }),
  );
  for (const [i, polygon] of polygons.entries()) {
    const name = 'geometry_' + i;
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    });
    await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }, name));
  }
  const size = a.acreage;
  if (size > 0 && Math.round(size * 43560) > 0) {
    for (const field of ['lot_type', 'lot_size_acre', 'lot_area_sqft'])
      trace('acreage', 'lot', field);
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
