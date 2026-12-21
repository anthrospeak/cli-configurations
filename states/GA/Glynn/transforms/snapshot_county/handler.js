const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Selected parcels, normalized situs and categories, withheld ambiguous prices.
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
const valid = (id) => typeof id === 'string' && /^0[1-9]\d{5}$/.test(id);
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13127\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
// Count only. Do not download other parcels or use the result to add any facts.
function countQuery(a) {
  return {
    dataset: [dataset],
    config: ['default'],
    split: ['train'],
    where: [
      `"county_fips"='13127' AND "last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`,
    ],
    length: ['0'],
  };
}
function saleCount(data) {
  if (
    data.error ||
    !Array.isArray(data.rows) ||
    data.rows.length ||
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train') ||
    !Number.isSafeInteger(data.num_rows_total) ||
    data.num_rows_total < 1
  )
    throw new InvalidEvidence('INVALID_SALE_COUNT');
  return data.num_rows_total;
}
// Reject conflicting place codes. Never supply either field from the other.
function supportedPlace(city, zip) {
  const codes = {
    BRUNSWICK: ['31520', '31523', '31525'],
    'SAINT SIMONS ISLAND': ['31522'],
    'ST SIMONS ISLAND': ['31522'],
    'SEA ISLAND': ['31561'],
    'JEKYLL ISLAND': ['31527'],
    WAVERLY: ['31565'],
  };
  return codes[city.trim().toUpperCase()]?.includes(zip);
}
function select(data, id) {
  const result = data.rows?.[0],
    a = result?.row;
  if (
    !valid(id) ||
    data.error ||
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train') ||
    data.num_rows_total !== 1 ||
    data.rows?.length !== 1 ||
    result?.truncated_cells?.length !== 0 ||
    !Array.isArray(data.rows) ||
    !/^stp_[A-Za-z0-9]+$/.test(a?.id ?? '') ||
    (a.unit != null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '13127' ||
    a.state !== 'GA' ||
    typeof a.street !== 'string' ||
    !/^[1-9]\d*[a-z]? +[a-z0-9]/i.test(a.street.trim()) ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !supportedPlace(a.city, a.zip) ||
    typeof a.id !== 'string' ||
    !Array.isArray(result.truncated_cells) ||
    ![
      'unit',
      'property_type',
      'year_built',
      'sqft',
      'lot_sqft',
      'heating_type',
      'central_air',
      'last_sold_date',
      'last_sold_price',
    ].every((k) => Object.hasOwn(a, k)) ||
    ![null, true, false].includes(a.central_air)
  )
    throw new InvalidEvidence('INVALID_SNAPSHOT_RECORD');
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
    (price !== null && (!Number.isSafeInteger(price) || price <= 0))
  )
    throw new InvalidEvidence('INVALID_SALE');
  return a;
}

const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|AND|OR|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Aly Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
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
function address(number, pre, name, type, post, unit, city, zip, state = 'GA') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /\b(?:RD|CT|LN|DR|AVE|ST|HWY|WAY|CIR|PL|TRL) +\d/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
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
    throw new InvalidEvidence('INVALID_SITUS');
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
      /^(?:GA |US |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street);
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line)) throw new InvalidEvidence('AMBIGUOUS_ADDRESS');
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (/^[A-Z]-[A-Z]$|^\d+-\d+$/.test(unit || inline?.[1] || ''))
    throw new InvalidEvidence('POSSIBLE_UNIT_RANGE');
  if (inline && separate && inline[1] !== unit) throw new InvalidEvidence('CONFLICTING_UNITS');
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw new InvalidEvidence('AMBIGUOUS_UNIT');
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
    county_name: 'Glynn',
  };
  const latitude = a.lat,
    longitude = a.lng;
  // Sanity check against the rounded-out Glynn County extent.
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    throw new InvalidEvidence('INVALID_COORDINATE');
  if (!(latitude >= 31.01 && latitude <= 31.454 && longitude >= -81.7836 && longitude <= -81.267))
    throw new InvalidEvidence('INCONSISTENT_COORDINATES');
  return { site, latitude, longitude };
}

function writer(output, input, capture) {
  const req = 'source_http_request';
  const { add, link } = output;
  function entity(type, data, index = '') {
    const name = type + index;
    add(name, data);
    link(type + '_has_source_http_request', name, req);
    return name;
  }
  function property(fields, site, location, name, original_url) {
    add(req, capture.request);
    const doc = input.capture_documents?.[capture.name];
    link('source_http_request_has_source_document', req, doc);
    entity('property', fields);
    link('property_has_address', 'property', entity('normalized_address', site));
    if (location) link('property_has_location', 'property', entity('location', location));
    link(
      'property_has_file',
      'property',
      entity('file', { name, original_url, file_format: null }),
    );
  }
  return { property, link, entity };
}

// Only explicit evidence checks produce decisions. Host read/write errors propagate.
class InvalidEvidence extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
class TemporaryFailure extends Error {}

function readJson(ctx, name) {
  const raw = ctx.readCaptureBytes(name).toString();
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new InvalidEvidence('MALFORMED_JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new InvalidEvidence('INVALID_RESPONSE');
  if ([429, 502, 503, 504].includes(data.error?.code)) throw new TemporaryFailure();
  if (data.error) throw new InvalidEvidence('SOURCE_ERROR');
  return data;
}

// Build the complete graph in memory before making any host writes.
function graph() {
  const entities = [];
  const links = [];
  function add(name, fields) {
    entities.push([name, fields]);
  }
  function link(type, from, to) {
    links.push({ type, from, to, name: [type, from, to].join('_') });
  }
  return { entities, links, add, link };
}

export async function handler(ctx) {
  const captures = ctx.input?.captures?.captures;
  if (
    !Array.isArray(captures) ||
    !captures.length ||
    captures.some((c) => typeof c?.name !== 'string') ||
    new Set(captures.map((c) => c.name)).size !== captures.length
  )
    return ctx.reject('INVALID_CAPTURE_LIST');
  if (!ctx.input.capture_documents) return ctx.block('EMBED_CAPTURES_REQUIRED');
  if (captures.some((c) => !ctx.input.capture_documents[c.name]))
    return ctx.reject('MISSING_CAPTURE_DOCUMENT');

  let result;
  try {
    result = build(ctx, captures);
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject(error.code);
    if (error instanceof TemporaryFailure) return ctx.retry('SOURCE_TEMPORARILY_UNAVAILABLE');
    throw error;
  }
  for (const [name, fields] of result.entities) await ctx.writeJson(name, fields);
  for (const link of result.links) await ctx.writeRelationship(link);
}

function build(ctx, captures) {
  const output = graph();
  function read(c, name, expected) {
    const q = c?.request?.multiValueQueryString;
    if (
      c?.name !== name ||
      c.request?.method !== 'GET' ||
      c.request.url !== url ||
      Object.keys(c.request).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k)) ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(
        (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
      )
    )
      throw new InvalidEvidence('INVALID_CAPTURE_REQUEST');
    return readJson(ctx, name);
  }
  const c = captures.find((x) => x.name === 'record'),
    count = captures.find((x) => x.name === 'count');
  const q = c?.request?.multiValueQueryString;
  const id = /"parcel_apn"='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1];
  if (!valid(id)) throw new InvalidEvidence('INVALID_PARCEL_QUERY');
  const selector = ctx.input.captures.request_identifier;
  if (selector != null && selector !== id && selector !== id.slice(0, 2) + '-' + id.slice(2))
    throw new InvalidEvidence('CONFLICTING_REQUEST_IDENTIFIER');
  const a = select(read(c, 'record', query(id)), id);
  const priced = a.last_sold_price !== null;
  if (captures.length !== (priced ? 2 : 1)) throw new InvalidEvidence('INVALID_CAPTURE_COUNT');
  // Suppress potentially pooled consideration when the same date and amount recur.
  const unique = priced && saleCount(read(count, 'count', countQuery(a))) === 1;
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  const { site, latitude, longitude } = siteOf(a);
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
  if (typeof a.property_type !== 'string' || !Object.hasOwn(types, a.property_type))
    throw new InvalidEvidence('UNSUPPORTED_PROPERTY_TYPE');
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential';
  if (a.year_built !== null) {
    if (
      !Number.isInteger(a.year_built) ||
      !/^[12]\d{3}$/.test(a.year_built) ||
      Number(a.year_built) > 2026
    )
      throw new InvalidEvidence('INVALID_BUILDING_YEAR');
    fields.property_structure_built_year = Number(a.year_built);
  }
  if (a.sqft !== null) {
    if (!Number.isSafeInteger(a.sqft) || a.sqft < 10)
      throw new InvalidEvidence('INVALID_LIVING_AREA');
    fields.livable_floor_area = String(a.sqft);
  }
  const { property, entity, link } = writer(output, ctx.input, c);
  property(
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
    'RealEstateDataset.com Glynn County GA 2026-12 (CC BY-NC 4.0)',
    href,
  );

  link(
    'normalized_address_has_geometry',
    'normalized_address',
    entity('geometry', { latitude, longitude }),
  );
  link('property_has_parcel', 'property', entity('parcel', { parcel_identifier: a.parcel_apn }));
  if (a.lot_sqft !== null) {
    if (!Number.isSafeInteger(a.lot_sqft) || a.lot_sqft < 1)
      throw new InvalidEvidence('INVALID_LOT_AREA');
    link(
      'property_has_lot',
      'property',
      entity('lot', {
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
    link(
      'property_has_utility',
      'property',
      entity('utility', {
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
        ...(heat === 'Electric' ? { heating_fuel_type: 'Electric' } : {}),
        cooling_system_type: a.central_air === true ? 'CentralAir' : null,
      }),
    );
  }
  if (a.last_sold_date) {
    const sale = { ownership_transfer_date: a.last_sold_date };
    if (unique) sale.purchase_price_amount = a.last_sold_price;
    link('property_has_sales_history', 'property', entity('sales_history', sale));
  }
  if (count) {
    const name = 'source_http_request_count';
    const doc = ctx.input.capture_documents?.count;
    output.add(name, count.request);
    link('source_http_request_has_source_document', name, doc);
    link('sales_history_has_source_http_request', 'sales_history', name);
  }
  return output;
}
