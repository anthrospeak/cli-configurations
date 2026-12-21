const required = ['record'];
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
    TRACE: 'Trce',
    AV: 'Ave',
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
    /^\d+ /.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => placeholder.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|BLK|BLOCK|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY|BAYOU)$/.test(name) &&
      !/^(?:LA |US |LOUISIANA )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit &&
      (/^\d+-\d+$|^[A-Z]-[A-Z]$/.test(unit) ||
        !/^[A-Z0-9][A-Z0-9-]*$/.test(unit) ||
        /^0+$/.test(unit))) ||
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
      /^(?:LA |US |LOUISIANA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (
    typeof a.street !== 'string' ||
    (a.unit !== null && typeof a.unit !== 'string') ||
    a.state !== 'LA' ||
    (a.city !== null && typeof a.city !== 'string') ||
    typeof a.zip !== 'string' ||
    !place(clean(a.city), a.zip) ||
    /[\r\n]/.test(a.street.trim())
  )
    throw invalid;
  const line = clean(a.street);
  const marker =
    /(?:^| )(?:(?:UNIT |SUITE |STE |APT )#? ?|# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line)) throw invalid;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit) throw invalid;
  if (
    separate &&
    !/^(?:(?:(?:UNIT |SUITE |STE |APT )#? ?|# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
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
    county_name: 'St. Tammany',
  };
  return site;
}

function sameRequest(actual, expected) {
  if (
    Object.keys(actual ?? {}).length !== 3 ||
    !expected?.multiValueQueryString
  )
    return false;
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

// RealEstateDataset.com U.S. Property Records, 2026-12. CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Use the publisher's APN verbatim.
const columns =
  'id street unit city state zip lat lng parcel_apn county_fips property_type beds baths sqft lot_sqft year_built heating_type central_air pool garage waterfront fireplace basement last_sold_price last_sold_date'.split(
    ' ',
  );
function expectedRow(a) {
  return (
    !!a &&
    Object.keys(a).length === columns.length &&
    columns.every((k) => Object.hasOwn(a, k))
  );
}
const dataset = 'realestatedataset/us-property-records';
function request(id) {
  return {
    url: 'https://datasets-server.huggingface.co/filter',
    method: 'GET',
    multiValueQueryString: {
      dataset: [dataset],
      config: ['default'],
      split: ['train'],
      where: [`"county_fips"='22103' AND "parcel_apn"='${id}'`],
      length: ['2'],
    },
  };
}

const isPin = (id) =>
  typeof id === 'string' && /^(?!0+$)(?:[0-9]{1,6}|[0-9]{10})$/.test(id);

// Broad local bounds for outlier rejection only. FIPS is checked separately.
function point(longitude, latitude) {
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    latitude < 30.149 ||
    latitude > 30.713 ||
    longitude < -90.264 ||
    longitude > -89.52
  )
    throw invalid;
  return { latitude, longitude };
}

function verify(ctx, archive) {
  // A direct parcel_id input leaves the CLI's request_identifier null.
  // Verify the full captured filter even when the CLI supplies the ID.
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const id =
    archive.request_identifier ??
    /"parcel_apn"='([0-9A-Z]+)'$/.exec(where)?.[1];
  if (
    !isPin(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  const req = request(id),
    data = evidence(ctx, 'record', req);
  const result = data.rows?.[0],
    a = result?.row;
  if (
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train') ||
    data.num_rows_total !== 1 ||
    !Array.isArray(data.rows) ||
    data.rows.length !== 1 ||
    !Array.isArray(result?.truncated_cells) ||
    result.truncated_cells.length ||
    !expectedRow(a) ||
    a.county_fips !== '22103' ||
    a.parcel_apn !== id ||
    typeof a.id !== 'string' ||
    !/^stp_[A-Za-z0-9]+$/.test(a.id) ||
    !Object.hasOwn(a, 'heating_type') ||
    ![true, false, null].includes(a.central_air)
  )
    throw invalid;
  const site = siteAddress(a);
  const { latitude, longitude } = point(a.lng, a.lat);
  if (
    a.last_sold_price !== null &&
    (!Number.isSafeInteger(a.last_sold_price) || a.last_sold_price < 0)
  )
    throw invalid;
  const date = a.last_sold_date;
  if (date === null) {
    if (a.last_sold_price !== null) throw invalid;
  } else if (
    typeof date !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    date < '1800-01-01' ||
    date > '2026-06-03' ||
    ['1899-12-30', '1900-01-01'].includes(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw invalid;
  const types = {
    single_family: 'SingleFamily',
    townhouse: 'Townhouse',
    multi_family: 'MultipleFamily',
    manufactured: 'ManufacturedHome',
    apartment: 'Apartment',
    condo: 'Condominium',
    coop: 'Cooperative',
    land: 'LandParcel',
  };
  const fields = {
    parcel_identifier: a.parcel_apn,
    property_type: types[a.property_type],
    property_legal_description_text: null,
  };
  if (
    typeof a.property_type !== 'string' ||
    !Object.hasOwn(types, a.property_type)
  )
    throw invalid;
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential';
  if (a.year_built !== null) {
    if (
      !Number.isInteger(a.year_built) ||
      !/^[12]\d{3}$/.test(a.year_built) ||
      Number(a.year_built) > 2026
    )
      throw invalid;
    fields.property_structure_built_year = Number(a.year_built);
  }
  if (a.sqft !== null) {
    if (!Number.isSafeInteger(a.sqft) || a.sqft <= 0) throw invalid;
    fields.livable_floor_area = String(a.sqft);
  }
  if (
    a.lot_sqft !== null &&
    (!Number.isSafeInteger(a.lot_sqft) || a.lot_sqft < 1)
  )
    throw invalid;

  return { a, site, fields, latitude, longitude, req };
}
async function write(
  ctx,
  { a, site, fields, latitude, longitude, req },
  entity,
  link,
) {
  const trace = (key, entity, field) =>
    ctx.map('record', ['rows', 0, 'row', key], { entity, field });
  trace('parcel_apn', 'property', 'parcel_identifier');
  trace('property_type', 'property', 'property_type');
  if (fields.property_usage_type)
    trace('property_type', 'property', 'property_usage_type');
  if (a.year_built)
    trace('year_built', 'property', 'property_structure_built_year');
  if (a.sqft) trace('sqft', 'property', 'livable_floor_area');
  if (a.last_sold_date)
    trace('last_sold_date', 'sales_history', 'ownership_transfer_date');
  trace('lat', 'location', 'latitude');
  trace('lng', 'location', 'longitude');
  for (const [key, field] of [
    ['city', 'city_name'],
    ['state', 'state_code'],
    ['zip', 'postal_code'],
    ['county_fips', 'county_name'],
  ])
    if (site[field]) trace(key, 'normalized_address', field);
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'route_number',
    'unit_identifier',
  ])
    if (site[field])
      trace(
        field === 'unit_identifier' && a.unit ? 'unit' : 'street',
        'normalized_address',
        field,
      );

  trace('parcel_apn', 'parcel', 'parcel_identifier');
  trace('lat', 'geometry', 'latitude');
  trace('lng', 'geometry', 'longitude');
  if (a.lot_sqft)
    for (const field of ['lot_area_sqft', 'lot_type'])
      trace('lot_sqft', 'lot', field);
  await entity('property', fields);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      latitude,
      longitude,
      lot: null,
      block: null,
      section: null,
      range: null,
      township: null,
    }),
  );
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'RealEstateDataset.com St. Tammany Parish LA 2026-12 (CC BY-NC 4.0), normalized extract',
      original_url: href(req),
      file_format: null,
    }),
  );
  await link(
    'normalized_address_has_geometry',
    'normalized_address',
    await entity('geometry', { latitude, longitude }),
  );
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.parcel_apn }),
  );
  if (a.lot_sqft !== null) {
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_type:
          a.lot_sqft > 10890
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
        lot_area_sqft: a.lot_sqft,
      }),
    );
  }
  // Room counts and amenity flags do not establish the required room finish.
  // Forced air specifies distribution, not a fuel or a central system.
  const heating = {
    electric: 'Electric',
    gas: 'Gas',
    heat_pump: 'HeatPump',
    baseboard: 'Baseboard',
    radiant: 'Radiant',
  };
  const heat = Object.hasOwn(heating, a.heating_type)
    ? heating[a.heating_type]
    : null;
  if (heat) trace('heating_type', 'utility', 'heating_system_type');
  if (a.central_air === true)
    trace('central_air', 'utility', 'cooling_system_type');
  if (heat || a.central_air === true) {
    await link(
      'property_has_utility',
      'property',
      await entity('utility', {
        public_utility_type: null,
        sewer_type: null,
        water_source_type: null,
        plumbing_system_type: null,
        plumbing_system_type_other_description: null,
        electrical_panel_capacity: null,
        electrical_wiring_type: null,
        hvac_condensing_unit_present: null,
        electrical_wiring_type_other_description: null,
        solar_panel_type: null,
        solar_panel_type_other_description: null,
        smart_home_features: null,
        smart_home_features_other_description: null,
        hvac_unit_condition: null,
        hvac_unit_issues: null,
        heating_system_type: heat,
        cooling_system_type: a.central_air === true ? 'CentralAir' : null,
      }),
    );
  }

  // The partial mirror cannot establish that consideration was allocated to this APN.
  if (a.last_sold_date) {
    await link(
      'property_has_sales_history',
      'property',
      await entity('sales_history', {
        ownership_transfer_date: a.last_sold_date,
      }),
    );
  }
}

// The mirror includes out-of-state place/ZIP pairs even with the correct FIPS.
// Validate the supplied pair, never use this table to provide missing values.
function place(city, zip) {
  const places = {
    SLIDELL: ['70458', '70460', '70461'],
    COVINGTON: ['70433', '70435'],
    MANDEVILLE: ['70448', '70471'],
    MADISONVILLE: ['70447'],
    'ABITA SPRINGS': ['70420'],
    LACOMBE: ['70445'],
    'PEARL RIVER': ['70452'],
    FOLSOM: ['70437'],
    BUSH: ['70431'],
    SUN: ['70463'],
  };
  return Object.hasOwn(places, city) && places[city].includes(zip);
}
