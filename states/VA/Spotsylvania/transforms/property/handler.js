// RealEstateDataset.com, U.S. Property Records, 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Direct lookup by the mirror's zero-based row index, guarded by the source ID
// and verbatim APN. Never treat an offset as a persistent parcel identifier.
const url = 'https://datasets-server.huggingface.co/rows';
function selector(key) {
  if (typeof key !== 'string') return null;
  const m = /^(\d{9}):(stp_[a-zA-Z0-9]{10}):([A-Z0-9 -]{3,32})$/.exec(key);
  // VA shard interval in this release, from the publisher's per-state counts.
  if (!m || m[1] < '129667910' || m[1] >= '133068254') return null;
  // Keep the publisher's exact APN. Never guess separators in compact map numbers.
  const compact = /^(?!0+$)(?:\d{3,8}|\d{1,3}[A-Z]\d{1,6}[A-Z]?)$/;
  const segmented = /^\d{1,3}[A-Z]?(?:(?: +|-)[A-Z0-9]{1,6}){2,4}$/;
  if (!compact.test(m[3]) && !segmented.test(m[3])) return null;
  return { offset: m[1], id: m[2], apn: m[3] };
}
const query = (key) => ({
  dataset: ['realestatedataset/us-property-records'],
  config: ['default'],
  split: ['train'],
  offset: [key.offset],
  length: ['1'],
});
const columns =
  'id street unit city state zip lat lng parcel_apn county_fips property_type beds baths sqft lot_sqft year_built heating_type central_air pool garage waterfront fireplace basement last_sold_price last_sold_date'.split(
    ' ',
  );
function matches(data, key) {
  const rec = data?.rows?.[0],
    a = rec?.row;
  return (
    data != null &&
    Object.keys(data).every((name) =>
      [
        'features',
        'rows',
        'num_rows_total',
        'num_rows_per_page',
        'partial',
        'dataset',
        'config',
        'split',
      ].includes(name),
    ) &&
    Object.keys(rec ?? {}).every((name) => ['row_idx', 'row', 'truncated_cells'].includes(name)) &&
    data?.partial === false &&
    data.num_rows_total === 140494284 &&
    ['dataset', 'config', 'split'].every(
      (k) => !Object.hasOwn(data, k) || data[k] === query(key)[k][0],
    ) &&
    Array.isArray(data.rows) &&
    data.rows.length === 1 &&
    Number.isSafeInteger(rec?.row_idx) &&
    String(rec.row_idx) === key.offset &&
    Array.isArray(rec.truncated_cells) &&
    rec.truncated_cells.length === 0 &&
    a?.id === key.id &&
    a.parcel_apn === key.apn &&
    // Fredericksburg postal sites can be in Spotsylvania. Exclude independent city FIPS 51630.
    a.county_fips === '51177' &&
    a.state === 'VA' &&
    Array.isArray(data.features) &&
    data.features.length === columns.length &&
    Object.keys(a).length === columns.length &&
    columns.every(
      (name, i) =>
        Object.hasOwn(a, name) &&
        data.features[i]?.name === name &&
        data.features[i].feature_idx === i,
    )
  );
}

// Selected records, normalized sites and property facts. Omit unallocated prices.
function select(a) {
  if (
    typeof a.street !== 'string' ||
    typeof a.city !== 'string' ||
    (a.unit !== null && typeof a.unit !== 'string') ||
    [a.street, a.city, a.unit].some((x) => /[\r\n]/.test(x)) ||
    typeof a.zip !== 'string' ||
    !/^22[45-9]\d{2}$/.test(a.zip) ||
    !clean(a.city) ||
    ![null, true, false].includes(a.central_air) ||
    (a.heating_type !== null && typeof a.heating_type !== 'string')
  )
    throw new InvalidEvidence('INVALID_PROPERTY_RECORD');
  const date = a.last_sold_date,
    price = a.last_sold_price;
  if (date === null && price === null) return a;
  if (
    typeof date !== 'string' ||
    date < '1800-01-01' ||
    ['1899-12-30', '1900-01-01'].includes(date) ||
    date > '2026-06-03' || // Last eligible sale in release 2026-12.
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (price !== null && (!Number.isSafeInteger(price) || price < 1000))
  )
    throw new InvalidEvidence('INVALID_RECORDED_SALE');
  return a;
}

const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|AND|OR|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Aly Ave Blf Blvd Bnd Cir Cp Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pike Pass Path Pkwy Pl Plz Pt Rd Rdg Run Spur Sq St Ter Trce Trl Trwy Tpke Ext Vis Vly Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    TERRACE: 'Ter',
    PLAZA: 'Plz',
    CAMP: 'Cp',
    TURNPIKE: 'Tpke',
    VALLEY: 'Vly',
    TRAILWAY: 'Trwy',
    POINT: 'Pt',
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
    /\b(?:ST|RD|CT|DR|LN|AVE|STREET|ROAD) +\d/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /^(?:\d+ |\d+-\d+)/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P\.? O\.? BOX|P\.?O\.? BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:VA |US |VIRGINIA |STATE )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw new InvalidEvidence('INVALID_SITE_ADDRESS');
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
      /^(?:VA |US |VIRGINIA |STATE )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function writer({ writeRelationship, writeJson, input }, capture) {
  const req = 'source_http_request';
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  async function entity(type, data, index = '') {
    const name = type + index;
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, req);
    return name;
  }
  async function property(fields, site, location, name, original_url) {
    await writeJson(req, capture.request);
    const doc = input.capture_documents?.[capture.name];
    await link('source_http_request_has_source_document', req, doc);
    await entity('property', fields);
    await link('property_has_address', 'property', await entity('normalized_address', site));
    if (location)
      await link('property_has_location', 'property', await entity('location', location));
    await link(
      'property_has_file',
      'property',
      await entity('file', { name, original_url, file_format: null }),
    );
  }
  return { property, link, entity };
}

class InvalidEvidence extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function parseEvidence(raw) {
  try {
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) throw new InvalidEvidence('INVALID_CAPTURE_JSON');
    throw error;
  }
}

export async function handler(ctx) {
  const { captures, capture_documents: docs } = ctx.input;
  if (!Array.isArray(captures?.captures) || !captures.captures.length)
    return ctx.reject('MISSING_CAPTURES');
  const names = captures.captures.map((c) => c?.name);
  if (names.some((n) => n !== 'record') || new Set(names).size !== names.length)
    return ctx.reject('INVALID_CAPTURE_NAMES');
  if (!docs || names.some((name) => !Object.hasOwn(docs, name) || !docs[name]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  try {
    return await transform(ctx);
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject(error.code);
    throw error;
  }
}

async function transform(ctx) {
  function read(c, name, expected) {
    const q = c?.request?.multiValueQueryString;
    if (
      c?.name !== name ||
      c.request?.method !== 'GET' ||
      c.request.url !== url ||
      Object.keys(c.request).some(
        (key) => !['method', 'url', 'multiValueQueryString'].includes(key),
      ) ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(
        (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
      )
    )
      throw new InvalidEvidence('INVALID_PROPERTY_REQUEST');
    return parseEvidence(ctx.readCaptureBytes(name).toString());
  }
  const captures = ctx.input.captures.captures;
  if (captures.length !== 1) return ctx.reject('UNEXPECTED_CAPTURE_COUNT');
  const c = captures[0];

  const key = selector(ctx.input.captures.request_identifier);
  if (!key) return ctx.reject('INVALID_ROW_SELECTOR');
  const q = query(key);
  const record = read(c, 'record', q);
  if (record?.error && [429, 502, 503, 504].includes(record.status))
    return ctx.retry('MIRROR_UNAVAILABLE');
  if (!matches(record, key)) return ctx.reject('INVALID_SNAPSHOT_RESPONSE');
  const a = select(record.rows[0].row);
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street);
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |LOT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line))
    throw new InvalidEvidence('AMBIGUOUS_HIGHWAY_OR_UNIT');
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (/\bLOT /.test(line) || /^LOT /.test(separate))
    throw new InvalidEvidence('AMBIGUOUS_SITE_UNIT');
  if (inline && separate && inline[1] !== unit) throw new InvalidEvidence('CONFLICTING_SITE_UNITS');
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |LOT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate)
  )
    throw new InvalidEvidence('AMBIGUOUS_SITE_UNIT');
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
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
    county_name: 'Spotsylvania',
  };
  if (['condo', 'coop', 'apartment'].includes(a.property_type) && !site.unit_identifier)
    throw new InvalidEvidence('UNRESOLVED_UNIT');
  if (pre && post) throw new InvalidEvidence('AMBIGUOUS_DIRECTION');
  const latitude = a.lat,
    longitude = a.lng;

  // Broad regional check for gross coordinate conflicts, not a spatial join.
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 37.8 ||
    latitude > 38.5 ||
    longitude < -78.1 ||
    longitude > -77.1
  )
    throw new InvalidEvidence('INVALID_COORDINATES');
  const types = {
    single_family: 'Building',
    townhouse: 'Building',
    multi_family: 'Building',
    manufactured: 'ManufacturedHome',
    apartment: 'Unit',
    condo: 'Unit',
    coop: 'Unit',
    land: 'LandParcel',
  };
  const fields = {
    parcel_identifier: a.parcel_apn,
    property_type: types[a.property_type],
    property_legal_description_text: null,
  };
  if (typeof a.property_type !== 'string' || !Object.hasOwn(types, a.property_type))
    throw new InvalidEvidence('UNSUPPORTED_PROPERTY_TYPE');
  if (site.unit_identifier && fields.property_type !== 'Unit')
    throw new InvalidEvidence('CONFLICTING_PROPERTY_TYPE');
  if (a.property_type === 'condo') fields.ownership_estate_type = 'Condominium';
  if (a.property_type === 'coop') fields.ownership_estate_type = 'Cooperative';
  if (a.property_type === 'townhouse') fields.structure_form = 'TownhouseRowhouse';
  if (a.property_type === 'apartment') fields.structure_form = 'ApartmentUnit';
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential';
  if (a.year_built !== null) {
    if (
      !Number.isInteger(a.year_built) ||
      !/^[12]\d{3}$/.test(a.year_built) ||
      Number(a.year_built) > 2026
    )
      throw new InvalidEvidence('INVALID_CONSTRUCTION_YEAR');
    fields.property_structure_built_year = Number(a.year_built);
  }
  if (a.sqft !== null) {
    if (!Number.isSafeInteger(a.sqft) || a.sqft <= 0)
      throw new InvalidEvidence('INVALID_LIVING_AREA');
    fields.livable_floor_area = String(a.sqft);
  }
  if (a.lot_sqft !== null && (!Number.isSafeInteger(a.lot_sqft) || a.lot_sqft < 1))
    throw new InvalidEvidence('INVALID_LOT_AREA');
  // The snapshot has no parcel allocation evidence. Publish only the transfer date.
  const trace = (key, entity, field) =>
    ctx.map('record', ['rows', 0, 'row', key], { entity, field });
  trace('parcel_apn', 'property', 'parcel_identifier');
  trace('property_type', 'property', 'property_type');
  for (const field of ['property_usage_type', 'structure_form', 'ownership_estate_type'])
    if (fields[field]) trace('property_type', 'property', field);
  if (a.year_built !== null) trace('year_built', 'property', 'property_structure_built_year');
  if (a.sqft !== null) trace('sqft', 'property', 'livable_floor_area');
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'route_number',
  ])
    if (site[field]) trace('street', 'normalized_address', field);
  if (inline) trace('street', 'normalized_address', 'unit_identifier');
  if (separate) trace('unit', 'normalized_address', 'unit_identifier');
  trace('county_fips', 'normalized_address', 'county_name');
  trace('county_fips', 'normalized_address', 'country_code');
  trace('city', 'normalized_address', 'city_name');
  trace('state', 'normalized_address', 'state_code');
  trace('zip', 'normalized_address', 'postal_code');
  trace('lat', 'location', 'latitude');
  trace('lng', 'location', 'longitude');
  if (a.last_sold_date) trace('last_sold_date', 'sales_history', 'ownership_transfer_date');
  const { property, entity, link } = writer(ctx, c);
  await property(
    fields,
    site,
    {
      latitude,
      longitude,
      lot: null,
      block: null,
      section: null,
      range: null,
      township: null,
    },
    'RealEstateDataset.com Spotsylvania County VA 2026-12, normalized (https://creativecommons.org/licenses/by-nc/4.0/)',
    href,
  );

  trace('lat', 'geometry', 'latitude');
  trace('lng', 'geometry', 'longitude');
  trace('parcel_apn', 'parcel', 'parcel_identifier');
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
    for (const field of ['lot_area_sqft', 'lot_size_acre', 'lot_type'])
      trace('lot_sqft', 'lot', field);
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_type:
          a.lot_sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
        lot_size_acre: a.lot_sqft / 43560,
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
  const heat = Object.hasOwn(heating, a.heating_type) ? heating[a.heating_type] : null;
  if (heat || a.central_air === true) {
    if (heat) trace('heating_type', 'utility', 'heating_system_type');
    if (a.central_air === true) trace('central_air', 'utility', 'cooling_system_type');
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
  if (a.last_sold_date) {
    const sale = { ownership_transfer_date: a.last_sold_date };
    await link('property_has_sales_history', 'property', await entity('sales_history', sale));
  }
}
