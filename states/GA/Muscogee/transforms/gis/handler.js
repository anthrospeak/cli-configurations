const required = ['boundaries', 'sites'];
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
      !/^(?:GA |US |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:GA |US |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (
    typeof a.street !== 'string' ||
    (a.unit !== null && typeof a.unit !== 'string') ||
    a.state !== 'GA' ||
    typeof a.city !== 'string' ||
    typeof a.zip !== 'string' ||
    !place(clean(a.city), a.zip) ||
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
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Muscogee',
  };
  return site;
}

function place(city, zip) {
  return (
    (city === 'COLUMBUS' && /^3190[134679]$|^3191[79]$/.test(zip)) ||
    (city === 'MIDLAND' && zip === '31820') ||
    (city === 'UPATOI' && zip === '31829') ||
    (city === 'FORT BENNING' && zip === '31905')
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
  if (!record) return ctx.skip('NO_RECORDED_SALE');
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

const isPin = (id) =>
  typeof id === 'string' && /^(?!000 000 000$)\d{3} \d{3} \d{3}$/.test(id);
const root =
  'https://ccggisprod.columbusga.org/server/rest/services/Energov/Energov/MapServer/';
const layers = {
  sites: [
    0,
    'TaxPIN,Address,AddressNumber,StreetPrefix,StreetName,StreetType,StreetSuffix,ZipCode,Subaddress,ZipCodeCity,City,BuildingNumber,Floor',
  ],
  boundaries: [1, 'TaxPIN,GISAcreage'],
};
function request(name, id) {
  const [layer, fields] = layers[name];
  return {
    url: root + layer + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["TaxPIN='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}

// Rounded-out Census TIGERweb bounding box (13215), for outlier rejection only.
function point(longitude, latitude) {
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    latitude < 32.37387 ||
    latitude > 32.60814 ||
    longitude < -85.08079 ||
    longitude > -84.66746
  )
    throw invalid;
  return { latitude, longitude };
}

function verify(ctx, archive) {
  const id = archive.request_identifier;
  const assembly = archive.assembly;
  if (
    !isPin(id) ||
    assembly?.record_key !== id ||
    assembly.dataset !== 'parcels' ||
    assembly.assembler !== 'by_pin' ||
    !Array.isArray(assembly.sources) ||
    assembly.sources.length !== 2 ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  for (const c of archive.captures) {
    const source = assembly.sources.find((s) => s?.source_id === c.name);
    const p = c.provenance;
    if (
      !source ||
      p?.source_id !== c.name ||
      p.original_name !== c.name ||
      p.input_key !== source.key ||
      !/^[a-f0-9]{64}$/.test(source.sha256) ||
      p.input_sha256 !== source.sha256 ||
      !sameRequest(p.original_request, request(c.name, id))
    )
      throw invalid;
  }
  function layer(name, type) {
    const data = evidence(ctx, name, request(name, id));
    if (
      !Array.isArray(data.features) ||
      data.features.length !== 1 ||
      data.features[0]?.attributes?.TaxPIN !== id ||
      data.geometryType !== type ||
      data.spatialReference?.wkid !== 4326 ||
      !data.features[0].geometry
    )
      throw invalid;
    return data.features[0];
  }
  const { attributes: a, geometry: g } = layer('sites', 'esriGeometryPoint');
  const boundary = layer('boundaries', 'esriGeometryPolygon');
  const coords = point(g.x, g.y);
  if (
    ![
      'StreetPrefix',
      'StreetSuffix',
      'Subaddress',
      'BuildingNumber',
      'Floor',
    ].every((k) => a[k] === null || typeof a[k] === 'string') ||
    clean(a.BuildingNumber) ||
    clean(a.Floor) ||
    !a.City ||
    !a.ZipCodeCity ||
    clean(a.City) !== clean(a.ZipCodeCity)
  )
    throw invalid;
  const site = siteAddress({
    street: a.Address,
    unit: a.Subaddress,
    city: a.ZipCodeCity,
    state: 'GA',
    zip: a.ZipCode,
  });
  if (
    site.street_number !== a.AddressNumber ||
    site.street_name !== clean(a.StreetName) ||
    clean(site.street_pre_directional_text) !== clean(a.StreetPrefix) ||
    clean(site.street_post_directional_text) !== clean(a.StreetSuffix) ||
    (suffix(clean(a.StreetType)) || null) !== site.street_suffix_type ||
    (clean(a.StreetType) && !site.street_suffix_type)
  )
    throw invalid;
  const rings = boundary.geometry.rings;
  if (!Array.isArray(rings) || !rings.length) throw invalid;
  const polygons = rings.map((r) => {
    if (
      !Array.isArray(r) ||
      r.length < 4 ||
      JSON.stringify(r[0]) !== JSON.stringify(r.at(-1)) ||
      r.some((p) => !Array.isArray(p) || p.length !== 2)
    )
      throw invalid;
    const polygon = r.map(([x, y]) => point(x, y));
    // Only simple exterior rings. Never emit an interior hole as its own parcel.
    if (
      r
        .slice(1)
        .reduce((s, [x, y], i) => s + (x - r[i][0]) * (y + r[i][1]), 0) <= 0
    )
      throw invalid;
    return polygon;
  });
  const size = boundary.attributes.GISAcreage;
  if (
    !Number.isFinite(size) ||
    size <= 0 ||
    !Number.isSafeInteger(Math.round(size * 43560)) ||
    Math.round(size * 43560) < 1
  )
    throw invalid;
  return { site, id, coords, polygons, size };
}
async function write(ctx, { site, id, coords, polygons, size }, entity, link) {
  const trace = (source, key, entity, field) =>
    ctx.map(source, ['features', 0, 'attributes', key], { entity, field });
  for (const entity of ['property', 'parcel'])
    trace('boundaries', 'TaxPIN', entity, 'parcel_identifier');
  for (const field of ['lot_size_acre', 'lot_type', 'lot_area_sqft'])
    trace('boundaries', 'GISAcreage', 'lot', field);
  for (const [k, field] of [
    ['AddressNumber', 'street_number'],
    ['StreetName', 'street_name'],
    ['StreetType', 'street_suffix_type'],
    ['StreetPrefix', 'street_pre_directional_text'],
    ['StreetSuffix', 'street_post_directional_text'],
    ['Subaddress', 'unit_identifier'],
    ['ZipCodeCity', 'city_name'],
    ['ZipCode', 'postal_code'],
  ]) {
    if (site[field]) trace('sites', k, 'normalized_address', field);
  }
  for (const [key, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ]) {
    const path = ['features', 0, 'geometry', key];
    ctx.map('sites', path, { entity: 'location', field });
    ctx.map('sites', path, {
      entity: 'geometry_site',
      class: 'geometry',
      field,
    });
  }
  for (const i of polygons.keys())
    ctx.map('boundaries', ['features', 0, 'geometry', 'rings', i], {
      entity: 'geometry_' + i,
      field: 'polygon',
    });
  const property = await entity('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  });
  const parcel = await entity('parcel', { parcel_identifier: id });
  await link('property_has_parcel', property, parcel);
  await link(
    'property_has_source_http_request',
    property,
    'source_http_request_sites',
  );
  await link(
    'property_has_address',
    property,
    await entity('normalized_address', site, 'sites'),
  );
  await link(
    'normalized_address_has_geometry',
    'normalized_address',
    await entity('geometry', coords, 'sites', 'geometry_site'),
  );
  await link(
    'property_has_location',
    property,
    await entity(
      'location',
      {
        ...coords,
        lot: null,
        block: null,
        township: null,
        section: null,
        range: null,
      },
      'sites',
    ),
  );
  for (const [i, polygon] of polygons.entries())
    await link(
      'parcel_has_geometry',
      parcel,
      await entity('geometry', { polygon }, 'boundaries', 'geometry_' + i),
    );
  for (const name of required)
    await link(
      'property_has_file',
      property,
      await entity(
        'file',
        {
          name: 'Columbus Consolidated Government, Muscogee ' + name,
          original_url: href(request(name, id)),
          file_format: null,
        },
        name,
        'file_' + name,
      ),
    );
  await link(
    'property_has_lot',
    property,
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
