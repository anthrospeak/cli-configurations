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
      !/^(?:KS |US |KANSAS )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:KS |US |KANSAS )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (
    typeof a.street !== 'string' ||
    (a.unit !== null && typeof a.unit !== 'string') ||
    a.state !== 'KS' ||
    (a.city !== null && typeof a.city !== 'string') ||
    typeof a.zip !== 'string' ||
    !place(clean(a.city) === 'UNINCORPORATED' ? '' : clean(a.city), a.zip) ||
    /[\r\n]/.test(a.street.trim())
  )
    throw invalid;
  const line = clean(a.street);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line)) throw invalid;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit) throw invalid;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalid;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  const site = {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city) === 'UNINCORPORATED' ? '' : clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Sedgwick',
  };
  return site;
}

function place(city, zip) {
  return (!city || /^[A-Z][A-Z '-]+$/.test(city)) && /^67\d{3}$/.test(zip);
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

// City of Goddard's Sedgwick County parcel snapshot. Site columns only.
const fields =
  'PIN,Prop_Addr,Prop_Unit,Prop_City,Prop_zip,Legal,ParcSqFTC,ParcAcresC,LandVal,ImprVal,TotVal,LandAsmtAM,ImprAsmtAM,TotAsmtAM,YRBuilt,FunctionDs,LivingUnit,SFLA'.split(
    ',',
  );
const validPin = (id) =>
  typeof id === 'string' && /^(?!0{8})[0-9]{8}$/.test(id);
function request(id) {
  return {
    url: 'https://services9.arcgis.com/TuMyQVg8YRPEnbjv/arcgis/rest/services/Sedgwick_County_Parcels_2021/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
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
    data.spatialReference?.wkid === 4326 &&
    a?.PIN === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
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
          p[0] < -97.85 ||
          p[0] > -97.1 ||
          p[1] < 37.4 ||
          p[1] > 37.95,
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

function verify(ctx, archive) {
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const id =
    archive.request_identifier ?? /^PIN='([0-9]{8})'$/.exec(where)?.[1];
  if (
    !validPin(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  const req = request(id),
    data = evidence(ctx, 'parcels', req);
  if (!exact(data, id)) throw invalid;
  const { attributes: a, centroid: c } = data.features[0];
  if (
    [
      'Prop_Addr',
      'Prop_City',
      'Prop_zip',
      'Prop_Unit',
      'Legal',
      'FunctionDs',
    ].some((k) => a[k] !== null && typeof a[k] !== 'string')
  )
    throw invalid;
  if (!clean(a.Prop_Addr)) return { skip: 'NO_SITUS' };
  const site = siteAddress({
    street: a.Prop_Addr,
    city: a.Prop_City,
    zip: a.Prop_zip,
    state: 'KS',
    unit: a.Prop_Unit,
  });
  if (
    !Number.isFinite(c?.x) ||
    !Number.isFinite(c.y) ||
    c.x < -97.85 ||
    c.x > -97.1 ||
    c.y < 37.4 ||
    c.y > 37.95
  )
    throw invalid;
  const legal = a.Legal?.trim() || null;
  const plat =
    /^LOT ([0-9]+[A-Z]?) BLOCK ([0-9]+[A-Z]?) (?!.*\b(?:LOT|BLOCK|EXC|AND)\b)/i.exec(
      legal || '',
    );
  const location = {
    latitude: c.y,
    longitude: c.x,
    lot: plat?.[1] ?? null,
    block: plat?.[2] ?? null,
    section: null,
    township: null,
    range: null,
  };
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  if (clean(a.FunctionDs) === 'SINGLE FAMILY RESIDENCE (DETACHED)') {
    property.property_usage_type = 'Residential';
    property.structure_form = 'SingleFamilyDetached';
  }
  for (const [key, field, min, max] of [
    ['YRBuilt', 'property_structure_built_year', 1800, 2021],
    ['LivingUnit', 'number_of_units', 1, 100000],
    ['SFLA', 'livable_floor_area', 10, 100000000],
  ]) {
    const v = a[key];
    if (v === 0 || v === null) continue;
    if (!Number.isSafeInteger(v) || v < min || v > max) throw invalid;
    property[field] = key === 'SFLA' ? String(v) : v;
  }
  const file = {
    name: 'City of Goddard – Sedgwick County parcel snapshot 2021, PIN ' + id,
    original_url: href(req),
  };
  const polygons = boundaries(data);
  const sqft = a.ParcSqFTC,
    acres = a.ParcAcresC;
  if (
    !polygons ||
    !Number.isFinite(sqft) ||
    sqft < 1 ||
    !Number.isFinite(acres) ||
    acres <= 0 ||
    Math.abs(acres * 43560 - sqft) > 1
  )
    throw invalid;
  const lot = {
    lot_size_acre: acres,
    lot_area_sqft: Math.round(sqft),
    lot_type:
      sqft > 10890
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
  };
  return {
    site,
    property,
    location,
    file,
    separateUnit: a.Prop_Unit,
    lot,
    polygons,
  };
}
async function write(
  ctx,
  { site, property, location, file, separateUnit, lot, polygons },
  entity,
  link,
) {
  const trace = (k, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', k], { entity, field });
  for (const [field, key] of Object.entries({
    parcel_identifier: 'PIN',
    property_legal_description_text: 'Legal',
    structure_form: 'FunctionDs',
    property_usage_type: 'FunctionDs',
    property_structure_built_year: 'YRBuilt',
    number_of_units: 'LivingUnit',
    livable_floor_area: 'SFLA',
  }))
    if (property[field] != null) trace(key, 'property', field);
  for (const field of ['lot', 'block'])
    if (location[field]) trace('Legal', 'location', field);
  for (const [key, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcels', ['features', 0, 'centroid', key], {
      entity: 'location',
      field,
    });
  for (const [field, value] of Object.entries(site)) {
    if (!value || ['country_code', 'state_code', 'county_name'].includes(field))
      continue;
    const key =
      {
        postal_code: 'Prop_zip',
        city_name: 'Prop_City',
        unit_identifier: clean(separateUnit) ? 'Prop_Unit' : 'Prop_Addr',
      }[field] || 'Prop_Addr';
    trace(key, 'normalized_address', field);
  }
  await entity('property', property);
  for (const [rel, type, value] of [
    ['address', 'normalized_address', site],
    ['location', 'location', location],
    ['file', 'file', file],
  ])
    await link('property_has_' + rel, 'property', await entity(type, value));
  trace('PIN', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: property.parcel_identifier }),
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
  for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
    trace(field === 'lot_size_acre' ? 'ParcAcresC' : 'ParcSqFTC', 'lot', field);
  await link('property_has_lot', 'property', await entity('lot', lot));
}
