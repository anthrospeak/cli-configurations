// Monroe County, Georgia. Public MGRC 911 Structure Point Map, layer 3,
// September 2022. Only request parcel, situs, status and valuation fields.
const url =
  'https://services1.arcgis.com/Ug5xGQbHsD8zuZzM/arcgis/rest/services/Monroe_County_911___Structure_Point_Map_WFL1/FeatureServer/3/query';
const fields = [
  'PARCELID',
  'PARCEL_NO',
  'MAP',
  'PARCEL',
  'ACCTSTATUS',
  'HOUSE_NO',
  'EXTENSION',
  'STDIRECT',
  'STREET_NAM',
  'STTYPE',
  'QUAD',
  'UNIT',
  'UNITTYPE',
  'ZIP',
  'LEGAL_DESC',
  'TOTALACRES',
  'DIGCLASS',
  'SUBD_NAME',
  'SUBD_LOT',
  'SUBD_BLK',
  'COUNTYZONING',
  'CURR_VAL',
  'PREV_VAL',
  'HISTYR1',
  'HISTVAL1',
  'HISTYR2',
  'HISTVAL2',
  'HISTYR3',
  'HISTVAL3',
  'A_VALUE',
  'P_VALUE',
  'FMVRES',
  'FMVCOM',
  'FMVACC',
];
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)(?:[A-Z]\d{2}|\d{3})[A-Z]? {0,4}\d{3}[A-Z0-9]{0,3}$/.test(id);
const query = (id) => ({
  where: ["PARCELID='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    valid(id) &&
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.PARCELID === id &&
    a.PARCEL_NO === id &&
    typeof a.MAP === 'string' &&
    typeof a.PARCEL === 'string' &&
    a.MAP.padEnd(4, ' ') + a.PARCEL === id &&
    a.ACCTSTATUS === 'TRUE' &&
    fields.every((k) => Object.hasOwn(a, k)) &&
    Object.keys(a).every((k) => fields.includes(k))
  );
}
const text = (x) => (x ?? '').trim();
function address(a) {
  let name = text(a.STREET_NAM).toUpperCase().replace(/ +/g, ' ');
  const suffix = text(a.STTYPE).toUpperCase(),
    pre = text(a.STDIRECT),
    post = text(a.QUAD);
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pkwy Pl Rd Run St Ter Trl Way Sq Trce Byp Ext Aly Pt Path Pass'.split(
      ' ',
    );
  const readType = (value) =>
    types.find((s) => s.toUpperCase() === value) ||
    {
      LANE: 'Ln',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      STREET: 'St',
      RIDGE: 'Rdg',
      COURT: 'Ct',
      CIRCLE: 'Cir',
      TRAIL: 'Trl',
    }[value] ||
    null;
  let type = readType(suffix);
  // Some GIS records include the entire street in STREET_NAM.
  if (!suffix && name.includes(' ')) {
    const parts = name.split(' ');
    type = readType(parts.at(-1));
    if (type) name = parts.slice(0, -1).join(' ');
  }
  const zip = text(a.ZIP),
    unit = text(a.UNIT).toUpperCase();
  const bad =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|UNADDRESSED|UNAVAILABLE|NOT AVAILABLE|NOT ASSIGNED|NO NAME|NO STREET|NO SITE|NO ADDRESS|NOT PROVIDED|TBD|TBA|T B D|VACANT|MULTIPLE|VARIOUS|NONE|NULL|N A|NA|PENDING|TEST|MISSING|REDACTED|X+|UNDEFINED|UNDETERMINED|UNIT|APT|STE|LOT|SUITE|BLDG|PO BOX|P O BOX|PARCEL|NONAME|ADDRESS)\b/;
  if (
    !Number.isInteger(a.HOUSE_NO) ||
    a.HOUSE_NO < 1 ||
    a.HOUSE_NO >= 99999 ||
    text(a.EXTENSION) ||
    (text(a.UNITTYPE) && (!unit || !/^(?:UNIT|APT|STE|SUITE|#)$/.test(text(a.UNITTYPE)))) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name.replaceAll('.', '')) ||
    /\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(name) ||
    (!type && (suffix || !/^(?:GA |US )?(?:HIGHWAY|HWY|ROUTE) \d+[A-Z]?$/.test(name))) ||
    [pre, post].some((s) => s && !/^(N|NE|E|SE|S|SW|W|NW)$/.test(s)) ||
    (unit && (bad.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^0+$/.test(unit))) ||
    (zip && !/^3\d{4}(?:-?\d{4})?$/.test(zip))
  )
    return null;
  const units = [...text(a.LEGAL_DESC).matchAll(/\b(?:UNIT|APT|SUITE)\s+#?([A-Z0-9-]+)\b/gi)];
  if (units.length && (units.length !== 1 || units[0][1].toUpperCase() !== unit)) return null;
  // WinGAP REALPROP.ZIP is the situs ZIP. Do not fill missing city or ZIP.
  return {
    street_number: String(a.HOUSE_NO),
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Monroe',
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
    route_number: /^(?:GA |US )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

// WinGAP REALPROP, CAMA Data Dictionary pp. 14–17. HISTYR1..3 are the
// roll year minus 2, 3 and 4. These are full valuations, not bills or taxes due.
function valuations(a) {
  if (![a.HISTYR1, a.HISTYR2, a.HISTYR3].every((y, i) => Number.isInteger(y) && y === 2020 - i))
    return null;
  const parts = [a.A_VALUE, a.P_VALUE, a.FMVRES, a.FMVCOM, a.FMVACC];
  if (
    !parts.every((v) => Number.isSafeInteger(v) && v >= 0) ||
    parts.reduce((s, v) => s + v, 0) !== a.CURR_VAL
  )
    return null;
  const amounts = [a.CURR_VAL, a.PREV_VAL, a.HISTVAL1, a.HISTVAL2, a.HISTVAL3];
  if (!amounts.every((v) => Number.isSafeInteger(v) && v >= 0) || !a.CURR_VAL) return null;
  const rows = [];
  for (const [i, v] of amounts.entries()) {
    if (!v) continue; // Zero history cannot distinguish a missing roll from a zero value.
    const row = {
      tax_year: a.HISTYR1 + 2 - i,
      property_market_value_amount: v,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (i === 0) {
      row.property_land_amount = a.A_VALUE + a.P_VALUE;
      row.property_building_amount = a.FMVRES + a.FMVCOM + a.FMVACC;
    }
    rows.push(row);
  }
  return rows;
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
          p[0] < -84.12428 ||
          p[0] > -83.70591 ||
          p[1] < 32.84835 ||
          p[1] > 33.20264,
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
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    captures = archive?.captures;
  if (!Array.isArray(captures)) return ctx.block('UNSUPPORTED_CAPTURE_FORMAT');
  if (captures.length !== 1 || captures[0]?.name !== 'parcel')
    return ctx.reject('INVALID_CAPTURE_SET');
  const request = captures[0].request,
    q = request?.multiValueQueryString;
  const id = /^PARCELID='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1];
  if (
    !valid(id) ||
    request.url !== url ||
    request.method !== 'GET' ||
    request.body != null ||
    request.json != null ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
    ) ||
    (archive.request_identifier != null && archive.request_identifier !== id)
  )
    return ctx.reject('INVALID_REQUEST');
  const doc = ctx.input.capture_documents?.parcel;
  if (!doc) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const raw = ctx.readCaptureBytes('parcel').toString();
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_CAPTURE_JSON');
    throw error;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('GIS_SERVICE_TEMPORARY');
  if (!exact(data, id)) return ctx.reject('INVALID_PARCEL');
  const a = data.features[0].attributes;
  for (const k of [
    'UNITTYPE',
    'STREET_NAM',
    'STTYPE',
    'STDIRECT',
    'QUAD',
    'EXTENSION',
    'UNIT',
    'ZIP',
    'LEGAL_DESC',
    'DIGCLASS',
    'COUNTYZONING',
    'SUBD_NAME',
    'SUBD_BLK',
    'SUBD_LOT',
  ])
    if (a[k] != null && typeof a[k] !== 'string') return ctx.reject('INVALID_PARCEL_FIELD');

  const site = address(a);
  if (!site) return ctx.reject('INVALID_SITE');
  const taxes = valuations(a);
  if (!taxes) return ctx.reject('INVALID_VALUATIONS');
  const polygons = boundaries(data),
    point = polygons && interior(polygons[0]);
  if (!point) return ctx.reject('INVALID_BOUNDARY');
  const legal = text(a.LEGAL_DESC);
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: 'LandParcel',
  };
  const usage = { R: 'Residential', I: 'Industrial', C: 'Commercial', A: 'Agricultural' };
  if (Object.hasOwn(usage, text(a.DIGCLASS)))
    property.property_usage_type = usage[text(a.DIGCLASS)];
  if (text(a.COUNTYZONING)) property.zoning = text(a.COUNTYZONING);
  if (text(a.SUBD_NAME) && !/\bMONROE COUNTY$/i.test(text(a.SUBD_NAME)))
    property.subdivision = text(a.SUBD_NAME);
  const lots = [...legal.matchAll(/\b(?:LT|LOT) +([A-Z0-9-]+)\b/gi)];
  const statedLot =
    lots.length === 1 &&
    !/\b(?:LT|LOT) +[A-Z0-9-]+ *(?:,|&|AND\b|TO\b|THRU\b)/i.test(legal) &&
    !/\bLAND LOT\b/i.test(legal) &&
    /^\d+[A-Z]?$/.test(lots[0][1])
      ? lots[0][1]
      : null;
  if (text(a.SUBD_LOT) && statedLot && text(a.SUBD_LOT) !== statedLot)
    return ctx.reject('CONFLICTING_LOT');
  const lot = text(a.SUBD_LOT) || statedLot;
  const location = {
    ...point,
    lot,
    block: text(a.SUBD_BLK) || null,
    township: null,
    range: null,
    section: null,
  };
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  const file = {
    name: 'Monroe County Georgia parcel map ' + id,
    original_url: href,
    file_format: null,
  };
  const size = a.TOTALACRES;
  if (
    size != null &&
    (!Number.isFinite(size) ||
      size < 0 ||
      !Number.isSafeInteger(Math.round(size * 43560)) ||
      (size > 0 && size * 43560 < 1))
  )
    return ctx.reject('INVALID_LOT_SIZE');
  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  trace('PARCELID', 'property', 'parcel_identifier');
  if (legal) trace('LEGAL_DESC', 'property', 'property_legal_description_text');
  if (property.property_usage_type) trace('DIGCLASS', 'property', 'property_usage_type');
  if (property.zoning) trace('COUNTYZONING', 'property', 'zoning');
  if (property.subdivision) trace('SUBD_NAME', 'property', 'subdivision');
  if (lot) trace(text(a.SUBD_LOT) ? 'SUBD_LOT' : 'LEGAL_DESC', 'location', 'lot');
  if (location.block) trace('SUBD_BLK', 'location', 'block');
  for (const [key, field] of Object.entries({
    HOUSE_NO: 'street_number',
    STREET_NAM: 'street_name',
    ...(text(a.STTYPE) ? { STTYPE: 'street_suffix_type' } : {}),
    STDIRECT: 'street_pre_directional_text',
    QUAD: 'street_post_directional_text',
    UNIT: 'unit_identifier',
    ZIP: 'postal_code',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  if (!text(a.STTYPE) && site.street_suffix_type)
    trace('STREET_NAM', 'normalized_address', 'street_suffix_type');
  if (site.route_number) trace('STREET_NAM', 'normalized_address', 'route_number');
  if (site.plus_four_postal_code) trace('ZIP', 'normalized_address', 'plus_four_postal_code');
  for (const field of ['latitude', 'longitude'])
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], { entity: 'location', field });
  for (const tax of taxes) {
    const index = a.HISTYR1 + 2 - tax.tax_year;
    const name = 'tax_' + tax.tax_year;
    trace('HISTYR' + Math.max(1, index - 1), name, 'tax_year');
    trace(
      ['CURR_VAL', 'PREV_VAL', 'HISTVAL1', 'HISTVAL2', 'HISTVAL3'][index],
      name,
      'property_market_value_amount',
    );
    if (!index) {
      for (const key of ['A_VALUE', 'P_VALUE']) trace(key, name, 'property_land_amount');
      for (const key of ['FMVRES', 'FMVCOM', 'FMVACC'])
        trace(key, name, 'property_building_amount');
    }
  }
  trace('PARCELID', 'parcel', 'parcel_identifier');
  for (const i of polygons.keys())
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: 'geometry_' + i,
      field: 'polygon',
    });
  if (size > 0)
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      trace('TOTALACRES', 'lot', field);
  const req = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  async function entity(type, value, suffix = '') {
    const name = type + suffix;
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, req);
    return name;
  }
  await ctx.writeJson(req, request);
  await link('source_http_request_has_source_document', req, doc);
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link('property_has_location', 'property', await entity('location', location));
  await link('property_has_file', 'property', await entity('file', file));
  for (const tax of taxes) {
    const name = await entity('tax', tax, '_' + tax.tax_year);
    await link('property_has_tax', 'property', name);
  }
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }));
  for (const [i, polygon] of polygons.entries())
    await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }, '_' + i));
  if (size > 0)
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_type: size > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_size_acre: size,
        lot_area_sqft: Math.round(size * 43560),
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
