// Public Meriwether County Georgia parcel layer, June 2023 snapshot.
// Request only parcel, situs, valuation and release-control fields.
const url =
  'https://services9.arcgis.com/Xv8vRekQ4FVHSSIe/arcgis/rest/services/MeriwetherParcels/FeatureServer/0/query';
const fields = [
  'Parcel_No',
  'Map',
  'Block',
  'Parcel',
  'SubParcel',
  'acctstatus',
  'no_release',
  'house_no',
  'extension',
  'stdirect',
  'street_nam',
  'sttype',
  'quad',
  'unit',
  'zip',
  'legal_desc',
  'totalacres',
  'digclass',
  'subd_name',
  'subd_lot',
  'subd_blk',
  'zoningcode',
  'curr_val',
  'prev_val',
  'histyr1',
  'histval1',
  'histyr2',
  'histval2',
  'histyr3',
  'histval3',
  'a_value',
  'p_value',
  'fmvres',
  'fmvcom',
  'fmvacc',
];
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)[A-Z0-9]{1,7}(?: +[A-Z0-9]{1,7}){1,3}$/.test(id) &&
  id.length <= 25;
const query = (id) => ({
  where: ["Parcel_No='" + id + "'"],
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
    a?.Parcel_No === id &&
    a.no_release === 0 &&
    a.acctstatus === -1 &&
    fields.every((k) => Object.hasOwn(a, k)) &&
    Object.keys(a).every((k) => fields.includes(k))
  );
}
const text = (x) => (x ?? '').trim();
function sameParcel(a) {
  // Map is unpadded in the component column. Never normalize Parcel_No itself.
  const map = text(a.Map),
    parcel = text(a.Parcel),
    sub = text(a.SubParcel);
  const prefix = map
    .replace(/^(\d{1,3})([A-Z]*)$/, (_, m, s) => m.padStart(3, '0') + s)
    .replace(/^([A-Z]{2})(\d)([A-Z]?)$/, (_, town, n, s) => town + '0' + n + s);
  return (
    !!map &&
    !!parcel &&
    !text(a.Block) &&
    a.Parcel_No ===
      prefix.padEnd(7, ' ') + parcel.padStart(3, '0') + (sub ? ' ' + sub.padStart(3, '0') : '')
  );
}

function address(a) {
  const name = text(a.street_nam).toUpperCase().replace(/ +/g, ' ');
  const suffix = text(a.sttype).toUpperCase(),
    pre = text(a.stdirect),
    post = text(a.quad);
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pkwy Pl Rd Run St Ter Trl Way Sq Trce Byp Ext Aly Pt Path Pass'.split(
      ' ',
    );
  const type =
    types.find((s) => s.toUpperCase() === suffix) ||
    (suffix === 'LANE' ? 'Ln' : suffix === 'ROAD' ? 'Rd' : null);
  const zip = text(a.zip),
    unit = text(a.unit).toUpperCase();
  const bad =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|UNADDRESSED|UNAVAILABLE|NOT AVAILABLE|NOT ASSIGNED|NO NAME|NO STREET|NO SITE|NO ADDRESS|NOT PROVIDED|TBD|TBA|T B D|VACANT|MULTIPLE|VARIOUS|NONE|NULL|N A|NA|PENDING|TEST|MISSING|REDACTED|X+|UNDEFINED|UNDETERMINED|UNIT|APT|STE|LOT|SUITE|BLDG|PO BOX|P O BOX|PARCEL|NONAME|ADDRESS)\b/;
  if (
    !Number.isInteger(a.house_no) ||
    a.house_no < 1 ||
    a.house_no >= 99999 ||
    text(a.extension) ||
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
  const units = [...text(a.legal_desc).matchAll(/\b(?:UNIT|APT|SUITE)\s+#?([A-Z0-9-]+)\b/gi)];
  if (units.length && (units.length !== 1 || units[0][1].toUpperCase() !== unit)) return null;
  // Only ZIP is the parcel situs. City and ZIP_CODE belong to the mailing record.
  return {
    street_number: String(a.house_no),
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Meriwether',
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
    route_number: /^(?:GA |US )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

// WinGAP REALPROP, CAMA Data Dictionary pp. 14–17. HISTYR1..3 are the
// roll year minus 2, 3 and 4. These are full valuations, not bills or taxes due.
function valuations(a) {
  if (
    ![a.histyr1, a.histyr2, a.histyr3].every(
      (y, i) => Number.isInteger(y) && y >= 1900 && y <= 2021 && y === a.histyr1 - i,
    )
  )
    return null;
  const parts = [a.a_value, a.p_value, a.fmvres, a.fmvcom, a.fmvacc];
  if (
    !parts.every((v) => Number.isSafeInteger(v) && v >= 0) ||
    parts.reduce((s, v) => s + v, 0) !== a.curr_val
  )
    return null;
  const amounts = [a.curr_val, a.prev_val, a.histval1, a.histval2, a.histval3];
  if (!amounts.every((v) => Number.isSafeInteger(v) && v >= 0) || !a.curr_val) return null;
  const rows = [];
  for (const [i, v] of amounts.entries()) {
    if (!v) continue; // Zero history cannot distinguish a missing roll from a zero value.
    const row = {
      tax_year: a.histyr1 + 2 - i,
      property_market_value_amount: v,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (i === 0) {
      row.property_land_amount = a.a_value + a.p_value;
      row.property_building_amount = a.fmvres + a.fmvcom + a.fmvacc;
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
          p[0] < -84.868 ||
          p[0] > -84.489 ||
          p[1] < 32.842 ||
          p[1] > 33.233,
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
  const ys = polygon.map((p) => p.latitude);
  const latitude = (Math.min(...ys) + Math.max(...ys)) / 2;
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
  const id = /^Parcel_No='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1];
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
    'Map',
    'Block',
    'Parcel',
    'SubParcel',
    'street_nam',
    'sttype',
    'stdirect',
    'quad',
    'extension',
    'unit',
    'zip',
    'legal_desc',
    'digclass',
    'zoningcode',
    'subd_name',
    'subd_blk',
    'subd_lot',
  ])
    if (a[k] != null && typeof a[k] !== 'string') return ctx.reject('INVALID_PARCEL_FIELD');
  if (!sameParcel(a)) return ctx.reject('CONFLICTING_PARCEL_KEY');
  const site = address(a);
  if (!site) return ctx.reject('INVALID_SITE');
  const taxes = valuations(a);
  if (!taxes) return ctx.reject('INVALID_VALUATIONS');
  const polygons = boundaries(data),
    point = polygons && interior(polygons[0]);
  if (!point) return ctx.reject('INVALID_BOUNDARY');
  const legal = text(a.legal_desc);
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: 'LandParcel',
  };
  const usage = { R: 'Residential', I: 'Industrial', C: 'Commercial', A: 'Agricultural' };
  if (Object.hasOwn(usage, text(a.digclass)))
    property.property_usage_type = usage[text(a.digclass)];
  if (text(a.zoningcode)) property.zoning = text(a.zoningcode);
  if (text(a.subd_name)) property.subdivision = text(a.subd_name);
  const lots = [...legal.matchAll(/\b(?:LT|LOT) +([A-Z0-9-]+)\b/gi)];
  const statedLot =
    lots.length === 1 && !/\bLAND LOT\b/i.test(legal) && /^\d+[A-Z]?$/.test(lots[0][1])
      ? lots[0][1]
      : null;
  if (text(a.subd_lot) && statedLot && text(a.subd_lot) !== statedLot)
    return ctx.reject('CONFLICTING_LOT');
  const lot = text(a.subd_lot) || statedLot;
  const location = {
    ...point,
    lot,
    block: text(a.subd_blk) || null,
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
    name: 'Meriwether County Georgia parcel map ' + id,
    original_url: href,
    file_format: null,
  };
  const size = a.totalacres;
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
  trace('Parcel_No', 'property', 'parcel_identifier');
  if (legal) trace('legal_desc', 'property', 'property_legal_description_text');
  if (property.property_usage_type) trace('digclass', 'property', 'property_usage_type');
  if (property.zoning) trace('zoningcode', 'property', 'zoning');
  if (property.subdivision) trace('subd_name', 'property', 'subdivision');
  if (lot) trace(text(a.subd_lot) ? 'subd_lot' : 'legal_desc', 'location', 'lot');
  if (location.block) trace('subd_blk', 'location', 'block');
  for (const [key, field] of Object.entries({
    house_no: 'street_number',
    street_nam: 'street_name',
    sttype: 'street_suffix_type',
    stdirect: 'street_pre_directional_text',
    quad: 'street_post_directional_text',
    unit: 'unit_identifier',
    zip: 'postal_code',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  if (site.route_number) trace('street_nam', 'normalized_address', 'route_number');
  if (site.plus_four_postal_code) trace('zip', 'normalized_address', 'plus_four_postal_code');
  for (const field of ['latitude', 'longitude'])
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], { entity: 'location', field });
  for (const tax of taxes) {
    const index = a.histyr1 + 2 - tax.tax_year;
    const name = 'tax_' + tax.tax_year;
    trace('histyr' + Math.max(1, index - 1), name, 'tax_year');
    trace(
      ['curr_val', 'prev_val', 'histval1', 'histval2', 'histval3'][index],
      name,
      'property_market_value_amount',
    );
    if (!index) {
      for (const key of ['a_value', 'p_value']) trace(key, name, 'property_land_amount');
      for (const key of ['fmvres', 'fmvcom', 'fmvacc'])
        trace(key, name, 'property_building_amount');
    }
  }
  trace('Parcel_No', 'parcel', 'parcel_identifier');
  for (const i of polygons.keys())
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: 'geometry_' + i,
      field: 'polygon',
    });
  if (size > 0)
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      trace('totalacres', 'lot', field);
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
