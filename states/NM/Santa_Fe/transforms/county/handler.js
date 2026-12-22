// City of Santa Fe, Santa Fe County Land Parcels (April 15, 2025).
// The UPC is a 19-character parcel key. Parcel_Num is a separate account number.
const fields =
  'UPC,Active_Sta,Situs_Line,Situs_Li_1,Situs_Li_2,Situs_City,Situs_Stat,Situs_Zip,Situs_Coun,Legal_Text,Acreage,Subdiv_Nam,Subdiv_Blo,Subdiv_Lot,Township,Range,Section';
const valid = (id) => typeof id === 'string' && /^(?!0{19}$)\d{19}$/.test(id);
function request(id) {
  return {
    method: 'GET',
    url: 'https://services7.arcgis.com/p0Gk2nDbPs7KEqSZ/arcgis/rest/services/SFC_Parcels_20250415/FeatureServer/0/query',
    multiValueQueryString: {
      where: ["UPC='" + id + "'"],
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
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length > 1
  )
    return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.UPC === id &&
      Object.keys(a).length === fields.split(',').length &&
      fields
        .split(',')
        .every((k) => Object.hasOwn(a, k) && (a[k] === null || typeof a[k] === 'string'))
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
          p[0] < -106.8 ||
          p[0] > -105.4 ||
          p[1] < 34.9 ||
          p[1] > 36.2,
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

const clean = (x) => x?.trim().replace(/\s+/g, ' ').toUpperCase() || '';
const placeholder =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|NULL|NONE|PENDING|UNAVAILABLE|UNDETERMINED|VARIOUS|MULTIPLE|NOT ASSIGNED|NO (?:ADDRESS|NAME|SITUS)|P ?O BOX|VACANT|N A|NA|X+)\b/;
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/;
const suffixes =
  'Aly Ave Blvd Bnd Cir Crk Crst Ct Cv Cyn Dr Gln Grv Hts Hl Hls Hwy Ln Lndg Loop Mnr Park Pass Path Pike Pkwy Pl Plz Pt Rd Rdg Run Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
function situs(a) {
  const city = clean(a.Situs_City),
    state = clean(a.Situs_Stat),
    country = clean(a.Situs_Coun);
  const zip = /^(8[78]\d{3})(?:-?(\d{4}))?$/.exec(clean(a.Situs_Zip));
  const line = clean(a.Situs_Line);
  if (
    !zip ||
    state !== 'NM' ||
    (country && !['US', 'USA', 'UNITED STATES'].includes(country)) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    placeholder.test((city + ' ' + line).replaceAll('.', ''))
  )
    return null;
  const extra = [a.Situs_Li_1, a.Situs_Li_2].map(clean).filter(Boolean);
  const unitRE = /^(?:(?:APT|UNIT|STE|SUITE) |# ?)([A-Z0-9][A-Z0-9-]*)$/;
  if (extra.length > 1 || (extra.length && !unitRE.test(extra[0]))) return null;
  const inline = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9][A-Z0-9-]*)$/.exec(line);
  const second = unitRE.exec(extra[0])?.[1];
  if (inline && second && inline[1] !== second) return null;
  const unit = inline?.[1] || second || null;
  if (unit && (/^0+$/.test(unit) || placeholder.test(unit))) return null;
  const tokens = (inline ? line.slice(0, inline.index) : line).split(' ');
  const number = tokens.shift();
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) return null;
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffix = tokens.length > 1 && suffixes.find((s) => s.toUpperCase() === tokens.at(-1));
  if (suffix) tokens.pop();
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null;
  const road = tokens.join(' ');
  // Preserve local Spanish street names such as CAMINO ... and AVENIDA ... intact.
  const route = /^(?:COUNTY RD|STATE RD|US HWY|NM HWY|NM|HIGHWAY) (\d+[A-Z]?)$/.exec(road);
  if (
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(road) ||
    !/[A-Z]/.test(road) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|SPC|TRLR|N|S|E|W|NW|NE|SW|SE)\b/.test(road) ||
    (!route &&
      !suffix &&
      !/^(?:CALLE|CAMINO|AVENIDA|PASEO|PLAZA|VIA|SENDA|VEREDA|ENTRADA|VISTA|CERRITO|RANCHO) [A-Z]/.test(
        road,
      )) ||
    (!route && /^(?:[A-Z] |\d+ )/.test(road))
  )
    return null;
  return {
    street_number: number,
    street_name: road,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    route_number: route?.[1] || null,
    unit_identifier: unit,
    city_name: city,
    state_code: state,
    county_name: 'Santa Fe',
    country_code: 'US',
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  };
}
function optional(value) {
  const text = value?.trim();
  return text && !/^(?:0+|-+|NONE|UNKNOWN|N\/A|NULL|TBD)$/i.test(text) ? text : null;
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures)) return ctx.block('UNSUPPORTED_ARCHIVE');
  const [c] = archive.captures;
  if (archive.assembly || archive.captures.length !== 1 || c?.name !== 'parcel')
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.parcel) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const req = c.request;
  const id = /^UPC='(\d{19})'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
  if (
    !valid(id) ||
    !sameRequest(req, request(id)) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('INVALID_PARCEL_REQUEST');
  let data;
  try {
    data = JSON.parse(ctx.readCaptureBytes('parcel').toString());
  } catch {
    return ctx.reject('MALFORMED_CAPTURE');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('SOURCE_TEMPORARY');
  if (!exact(data, id)) return ctx.reject('INVALID_PARCEL_RESPONSE');
  if (!data.features.length) return ctx.skip('NO_PARCEL');
  const a = data.features[0].attributes;
  if (clean(a.Active_Sta) !== 'A') return ctx.reject('UNCONFIRMED_ACTIVE_PARCEL');
  const addr = situs(a);
  if (!addr) return ctx.reject('UNVERIFIED_SITUS');
  const polygons = boundaries(data, 0),
    point = polygons && interior(polygons[0]);
  if (!point) return ctx.reject('INVALID_PARCEL_GEOMETRY');
  const size = clean(a.Acreage);
  if (
    size &&
    (!/^\d+(?:\.\d+)?(?: AC(?:RES?)?)?$/.test(size) ||
      !Number.isSafeInteger(Math.round(parseFloat(size) * 43560)))
  )
    return ctx.reject('INVALID_ACREAGE');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: optional(a.Legal_Text),
  };
  if (optional(a.Subdiv_Nam)) property.subdivision = optional(a.Subdiv_Nam);
  const grid = {
    township: 'Township',
    range: 'Range',
    section: 'Section',
    block: 'Subdiv_Blo',
    lot: 'Subdiv_Lot',
  };
  const location = { ...point };
  for (const [field, k] of Object.entries(grid)) location[field] = optional(a[k]);
  // Only accept a leading, delimited single lot in an otherwise unambiguous legal.
  const legal = property.property_legal_description_text || '';
  const lot = /^LOT ([A-Z0-9]+(?:-[A-Z0-9]+)*),\s*\d+(?:\.\d+)? AC\b/i.exec(legal);
  if (lot && (legal.match(/\bLOTS?\b/gi) || []).length === 1) {
    if (location.lot && clean(location.lot) !== clean(lot[1])) return ctx.reject('CONFLICTING_LOT');
    location.lot = lot[1];
  }
  const file = {
    name: 'Santa Fe County land parcel ' + id + ' (2025-04-15)',
    original_url: href(req),
  };
  const trace = (k, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', k], { entity, field });
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  await ctx.writeJson('source_http_request', req);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    ctx.input.capture_documents.parcel,
  );
  async function entity(type, value, name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, 'source_http_request');
    return name;
  }
  trace('UPC', 'property', 'parcel_identifier');
  if (property.property_legal_description_text)
    trace('Legal_Text', 'property', 'property_legal_description_text');
  if (property.subdivision) trace('Subdiv_Nam', 'property', 'subdivision');
  for (const [field, k] of Object.entries(grid))
    if (location[field])
      trace(field === 'lot' && !optional(a.Subdiv_Lot) ? 'Legal_Text' : k, 'location', field);
  for (const field of ['latitude', 'longitude'])
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], { entity: 'location', field });
  const keys = {
    city_name: 'Situs_City',
    state_code: 'Situs_Stat',
    postal_code: 'Situs_Zip',
    plus_four_postal_code: 'Situs_Zip',
    unit_identifier: clean(a.Situs_Li_1)
      ? 'Situs_Li_1'
      : clean(a.Situs_Li_2)
        ? 'Situs_Li_2'
        : 'Situs_Line',
  };
  for (const field of Object.keys(addr)) {
    if (addr[field] == null || field === 'county_name' || field === 'country_code') continue;
    trace(keys[field] || 'Situs_Line', 'normalized_address', field);
  }
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', addr));
  await link('property_has_location', 'property', await entity('location', location));
  await link('property_has_file', 'property', await entity('file', file));
  await writeBoundary(ctx, { a, polygons }, entity, link);
}
async function writeBoundary(ctx, { a, polygons }, entity, link) {
  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  trace('UPC', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.UPC }),
  );
  for (const [i, polygon] of polygons.entries()) {
    const name = 'geometry_' + i;
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    });
    await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }, name));
  }
  const size = parseFloat(a.Acreage);
  if (size > 0 && Math.round(size * 43560) > 0) {
    for (const field of ['lot_type', 'lot_size_acre', 'lot_area_sqft'])
      trace('Acreage', 'lot', field);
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
