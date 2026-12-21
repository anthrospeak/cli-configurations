// Polk County GIS, item 35b3159914344abfb768adaa5fbb2e71 (draft).
// One ORCATS account and its own related tables. All requests use the
// original selector. Do not follow map lots or enrich from other accounts.
const base =
  'https://services3.arcgis.com/FWPuekGF3cDrH7Fx/arcgis/rest/services/SalemTaxlots/FeatureServer/';
const layers = {
  account: [
    0,
    'County,PrimAccNum,Account_ID,ORTaxlot,SiteAddNam,SiteAddCty,SiteZip,PrpClsDsc,Dwelling,Acct_Acres,Acct_SqFt,AstLndVal,AstImpVal,AstValue',
    2,
  ],
  values: [5, 'ACCOUNT_ID,YEAR,CODE_AREA,VALUE_SOURCE,VALUE_ID,TAXABLE_AV', 1000],
  situs: [
    4,
    'ACCOUNT_ID,YEAR,HOUSE_NUMBER,STREET_NAME,STREET_TYPE,PRE_DIRECTION,DIRECTION,UNIT_NUMBER,CITY,STATE,ZIP',
    200,
  ],
  legal: [3, 'ACCOUNT_ID,SUBDIVISION,BLOCK,LOT', 50],
  improvements: [1, 'ACCOUNT_ID,YEAR,IMPR_ID,STAT_CLASS_DESC,YEAR_BUILT,EFFECTIVE_YEAR_BUILT', 500],
};
const required = Object.keys(layers).sort();
const valid = (id) => typeof id === 'string' && /^[0-9]{1,12}$/.test(id) && !/^0+$/.test(id);
function request(name, id) {
  const [index, fields, limit] = layers[name];
  return {
    url: base + index + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [index === 0 ? "PrimAccNum='" + id + "'" : 'ACCOUNT_ID=' + id],
      outFields: [fields],
      returnGeometry: [index === 0 ? 'true' : 'false'],
      ...(index === 0 ? { outSR: ['4326'] } : {}),
      resultRecordCount: [String(limit)],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  const [, fields, limit] = layers[name];
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length > limit ||
    (name === 'account' && data.features.length !== 1)
  )
    return false;
  const keys = fields.split(',').sort().join();
  return data.features.every((f) => {
    const a = f?.attributes;
    if (!a || Object.keys(a).sort().join() !== keys) return false;
    if (
      name === 'account' &&
      (a.County !== 27 ||
        a.PrimAccNum !== id ||
        typeof a.ORTaxlot !== 'string' ||
        !/^27[0-9A-Z.-]+$/.test(a.ORTaxlot))
    )
      return false;
    const numeric = name === 'account' ? a.Account_ID : a.ACCOUNT_ID;
    return Number.isSafeInteger(numeric) && String(numeric) === id.replace(/^0+/, '');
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
function text(value) {
  if (value == null) return '';
  if (typeof value !== 'string' || /[\r\n]/.test(value)) throw invalid;
  return value.trim().replace(/ +/g, ' ').toUpperCase();
}
function address(line, city, zip, unit = '') {
  const match = / (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  if (match && unit && match[1] !== unit) throw invalid;
  const identifier = match?.[1] || unit || null;
  const words = (match ? line.slice(0, match.index) : line).split(' ');
  const number = words.shift(),
    direction = /^(N|S|W|E|NE|NW|SE|SW)$/;
  const pre = direction.test(words[0]) ? words.shift() : null;
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  if (words.at(-1) === 'AV') words[words.length - 1] = 'AVE';
  const suffix =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pl Rd St Ter Trl Way Pkwy Path Sq Run Plz Xing Pass Pt Cmn Rdg Bnd Vw Hts Cres'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1));

  if (!suffix) throw invalid;
  words.pop();
  const street = words.join(' ');
  if (
    !/[A-Z]/.test(street) ||
    !/^[1-9][0-9]{0,5}[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|UNNAMED|TBD|VACANT|NONE|NULL|LOT|UNIT|APT|STE|SUITE|BLDG|PO BOX|P O BOX|AND|[0-9]+)\b/.test(
      street,
    ) ||
    (identifier &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(identifier) ||
        /^(0+|UNKNOWN|NONE|TBD|NULL)$/.test(identifier))) ||
    (city && (!/^[A-Z][A-Z '-]*$/.test(city) || /^(UNKNOWN|NONE|NULL|TBD)$/.test(city))) ||
    (zip && !/^97\d{3}(-\d{4})?$/.test(zip))
  )
    throw invalid;
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: identifier,
    route_number: null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    county_name: 'Polk',
    state_code: 'OR',
    country_code: 'US',
  };
}
const year = (y) => Number.isInteger(y) && y >= 1800 && y <= 9999;
const money = (n) => Number.isSafeInteger(n) && n >= 0;
// ORCATS has component rows, including a working year beyond the account
// snapshot. Never promote the last row or apply today's split to an older roll.
function years(rows, a) {
  if (
    ![a.AstLndVal, a.AstImpVal, a.AstValue].every(money) ||
    a.AstLndVal + a.AstImpVal !== a.AstValue
  )
    throw invalid;
  const totals = new Map(),
    seen = new Set();
  for (const [index, v] of rows.entries()) {
    if (
      !year(v.YEAR) ||
      !money(v.TAXABLE_AV) ||
      !text(v.CODE_AREA) ||
      !money(v.VALUE_SOURCE) ||
      (v.VALUE_ID !== null && !money(v.VALUE_ID))
    )
      throw invalid;
    const key = JSON.stringify([v.YEAR, v.CODE_AREA, v.VALUE_SOURCE, v.VALUE_ID]);
    if (seen.has(key)) throw invalid;
    seen.add(key);
    const entry = totals.get(v.YEAR) ?? { year: v.YEAR, total: 0, indices: [] };
    entry.total += v.TAXABLE_AV;
    if (!money(entry.total)) throw invalid;
    entry.indices.push(index);
    totals.set(v.YEAR, entry);
  }
  const ordered = [...totals.values()].sort((a, b) => a.year - b.year);
  const matches = ordered.filter((v) => v.total === a.AstValue);
  if (matches.length !== 1 || ordered.at(-1).year - matches[0].year > 1) throw invalid;
  return ordered.filter((v) => v.year <= matches[0].year);
}
function verify(ctx, archive) {
  const id = archive.request_identifier;
  if (
    !valid(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id) ||
    archive.sourceUrl !== href(request('account', id))
  )
    throw invalid;
  const rows = {},
    docs = {};
  for (const c of archive.captures) {
    const n = c.name;
    if (c.path !== 'captures/' + n + '.json' || c.type !== 'json') throw invalid;
    const d = evidence(ctx, n, request(n, id));
    if (!exact(n, d, id)) throw invalid;
    docs[n] = d;
    rows[n] = d.features.map((f) => f.attributes);
  }
  const [a] = rows.account;
  if (!text(a.SiteAddNam)) return { skip: 'NO_SITUS' };
  if (!rows.values.length) return { skip: 'NO_VALUES' };
  const history = years(rows.values, a),
    current = history.at(-1).year;
  if (rows.situs.some((s) => !year(s.YEAR)) || rows.improvements.some((s) => !year(s.YEAR)))
    throw invalid;
  const sites = rows.situs.filter((s) => s.YEAR === current);
  if (sites.length !== 1) throw invalid;
  const [s] = sites;
  const site = address(
    text(a.SiteAddNam),
    text(a.SiteAddCty),
    text(a.SiteZip),
    text(s.UNIT_NUMBER),
  );
  const directions = [s.PRE_DIRECTION, s.DIRECTION].map(text).filter(Boolean);
  if (
    text(s.STATE) !== 'OR' ||
    text(s.HOUSE_NUMBER) !== site.street_number ||
    text(s.STREET_NAME) !== site.street_name ||
    text(s.STREET_TYPE) !== site.street_suffix_type.toUpperCase() ||
    directions.join() !==
      [site.street_pre_directional_text, site.street_post_directional_text]
        .filter(Boolean)
        .join() ||
    text(s.CITY) !== text(a.SiteAddCty) ||
    text(s.ZIP) !== text(a.SiteZip)
  )
    throw invalid;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  return verifyArea(
    details({
      a,
      rows,
      site,
      siteIndex: rows.situs.indexOf(s),
      property,
      history,
      current,
      account: docs.account,
    }),
  );
}
function trace(ctx, source, key, entity, field, index = 0) {
  ctx.map(source, ['features', index, 'attributes', key], { entity, field });
}
async function baseEntities(ctx, r, entity, link) {
  const { a, property, site, siteIndex } = r;
  await entity('property', property);
  trace(ctx, 'account', 'PrimAccNum', 'property', 'parcel_identifier');
  for (const [key, value] of Object.entries(site)) {
    if (value == null) continue;
    if (key.startsWith('street_')) trace(ctx, 'account', 'SiteAddNam', 'normalized_address', key);
    if (key === 'unit_identifier') {
      if (text(r.rows.situs[siteIndex].UNIT_NUMBER))
        trace(ctx, 'situs', 'UNIT_NUMBER', 'normalized_address', key, siteIndex);
      else trace(ctx, 'account', 'SiteAddNam', 'normalized_address', key);
    }
    if (key === 'city_name') trace(ctx, 'account', 'SiteAddCty', 'normalized_address', key);
    if (key.includes('postal_code')) trace(ctx, 'account', 'SiteZip', 'normalized_address', key);
  }
  trace(ctx, 'situs', 'STATE', 'normalized_address', 'state_code', siteIndex);
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request_situs',
  );
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Polk County account ' + a.PrimAccNum,
      original_url: href(request('account', a.PrimAccNum)),
    }),
  );
}
function details(r) {
  const { a, rows, account, property, current } = r;
  const polygons = boundaries(account),
    point = polygons && interior(polygons[0]);
  if (!point) throw invalid;
  const location = { ...point, township: null, range: null, section: null, block: null, lot: null };
  if (rows.legal.length === 1) {
    const [legal] = rows.legal;
    if (text(legal.SUBDIVISION)) property.subdivision = text(legal.SUBDIVISION);
    location.block = text(legal.BLOCK) || null;
    location.lot = text(legal.LOT) || null;
  }
  const cls = text(a.PrpClsDsc);
  if (/^RESIDENTIAL IMPROVED\b/.test(cls)) {
    property.property_usage_type = 'Residential';
    property.build_status = 'Improved';
  }
  if (/^VACANT LAND\b/.test(cls)) property.build_status = 'VacantLand';
  if (cls.endsWith(', ZONED RESIDENTIAL')) property.zoning = 'RESIDENTIAL';
  const buildings = rows.improvements.filter((b) => b.YEAR === current);
  const [b] = buildings;
  if (
    a.Dwelling === 'Y' &&
    buildings.length === 1 &&
    property.property_usage_type === 'Residential' &&
    year(b.YEAR_BUILT)
  ) {
    if (b.YEAR_BUILT > current) throw invalid;
    property.property_structure_built_year = b.YEAR_BUILT;
  }
  return { ...r, location, polygons, bIndex: rows.improvements.indexOf(b) };
}
async function writeSite(ctx, r, entity, link) {
  await baseEntities(ctx, r, entity, link);
  const { property, location, bIndex } = r;
  for (const field of ['property_usage_type', 'build_status', 'zoning'])
    if (property[field]) trace(ctx, 'account', 'PrpClsDsc', 'property', field);
  if (property.property_structure_built_year) {
    trace(ctx, 'improvements', 'YEAR_BUILT', 'property', 'property_structure_built_year', bIndex);
    await link('property_has_source_http_request', 'property', 'source_http_request_improvements');
  }
  if (property.subdivision) {
    trace(ctx, 'legal', 'SUBDIVISION', 'property', 'subdivision');
    await link('property_has_source_http_request', 'property', 'source_http_request_legal');
  }
  await link('property_has_location', 'property', await entity('location', location));
  if (location.lot || location.block) {
    for (const k of ['lot', 'block'])
      if (location[k]) trace(ctx, 'legal', k.toUpperCase(), 'location', k);
    await link('location_has_source_http_request', 'location', 'source_http_request_legal');
  }
  for (const field of ['latitude', 'longitude'])
    ctx.map('account', ['features', 0, 'geometry', 'rings', 0], { entity: 'location', field });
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
          p[0] < -123.8 ||
          p[0] > -123.0 ||
          p[1] < 44.65 ||
          p[1] > 45.15,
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

function verifyArea(r) {
  const { a } = r;
  const acres = a.Acct_Acres;
  if (acres !== null && (!Number.isFinite(acres) || acres < 0)) throw invalid;
  if (
    a.Acct_SqFt != null &&
    a.Acct_SqFt !== '' &&
    (typeof a.Acct_SqFt !== 'string' || !/^\d{1,12}$/.test(a.Acct_SqFt))
  )
    throw invalid;
  const sqft = Number(a.Acct_SqFt) || null;
  if (acres && sqft && Math.abs(acres * 43560 - sqft) > 219) throw invalid;
  return { ...r, acres, sqft };
}
async function write(ctx, r, entity, link) {
  await writeSite(ctx, r, entity, link);
  const { a, polygons, acres, sqft } = r;
  trace(ctx, 'account', 'PrimAccNum', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.PrimAccNum }),
  );
  for (const [i, polygon] of polygons.entries()) {
    const name = 'geometry_' + i;
    ctx.map('account', ['features', 0, 'geometry', 'rings', i], { entity: name, field: 'polygon' });
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', { polygon }, 'account', name),
    );
  }
  if (!acres && !sqft) return;
  if (acres) trace(ctx, 'account', 'Acct_Acres', 'lot', 'lot_size_acre');
  if (sqft) trace(ctx, 'account', 'Acct_SqFt', 'lot', 'lot_area_sqft');
  trace(ctx, 'account', sqft ? 'Acct_SqFt' : 'Acct_Acres', 'lot', 'lot_type');
  await link(
    'property_has_lot',
    'property',
    await entity('lot', {
      ...(acres ? { lot_size_acre: acres } : {}),
      lot_area_sqft: sqft,
      lot_type: (sqft ? sqft > 10890 : acres > 0.25)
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
