const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Selected parcels, normalized situs and categories, withheld ambiguous prices.
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)\d{3}[A-Z ]?\d{3}(?:[A-Z]?\d{1,5}|[A-Z])?$/.test(id);
// Keep the original APN spacing, including internal padding.
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13137\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
// Count only. Do not download other parcels or use the result to add any facts.
function countQuery(a) {
  return {
    dataset: [dataset],
    config: ['default'],
    split: ['train'],
    where: [
      `"county_fips"='13137' AND "last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`,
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
    CLARKESVILLE: ['30523'],
    CORNELIA: ['30531'],
    DEMOREST: ['30535'],
    'MOUNT AIRY': ['30563'],
    'MT AIRY': ['30563'],
    ALTO: ['30510'],
    BALDWIN: ['30511'],
    TOCCOA: ['30577'],
    'SAUTEE NACOOCHEE': ['30571'],
    LULA: ['30554'],
  };
  return codes[city.trim().toUpperCase()]?.includes(zip) === true;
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
    !Array.isArray(result?.truncated_cells) ||
    result.truncated_cells.length !== 0 ||
    !Array.isArray(data.rows) ||
    !a ||
    typeof a.id !== 'string' ||
    !/^stp_[A-Za-z0-9]+$/.test(a?.id ?? '') ||
    (a.unit != null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '13137' ||
    a.state !== 'GA' ||
    typeof a.street !== 'string' ||
    !/^[1-9]\d*[a-z]? +[a-z0-9]/i.test(a.street.trim()) ||
    /[\r\n]/.test(a.street) ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !supportedPlace(a.city, a.zip) ||
    !Object.hasOwn(a, 'unit') ||
    !Object.hasOwn(a, 'heating_type') ||
    (a.heating_type != null && typeof a.heating_type !== 'string') ||
    ![true, false, null].includes(a.central_air)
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
    (price !== null && (!Number.isSafeInteger(price) || price < 1000))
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
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|UNKN|UNSPECIFIED|UNDEVELOPED|UNLOCATED|NO SITUS|NOT ON FILE|NOT LISTED|TO BE DETERMINED|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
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
function address(number, pre, name, type, post, unit, city, zip, state = 'GA') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /\b\d+ +(?:[A-Z]+ +)*(?:RD|ST|AVE|DR|LN|CT|CIR|WAY)\b/.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|TRACT|SPACE|APARTMENT|FLOOR|ROOM|RM|P O B|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:GA |US |STATE |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(
        name,
      )) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw new InvalidEvidence('INVALID_ADDRESS');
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
      /^(?:GA |US |STATE |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street);
  if (/[\r\n]/.test(a.unit || '') || /\b(?:LOT|TRACT)\b/i.test(a.unit || ''))
    throw new InvalidEvidence('AMBIGUOUS_LOT_OR_UNIT');
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line))
    throw new InvalidEvidence('AMBIGUOUS_HIGHWAY_OR_UNIT');
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw new InvalidEvidence('CONFLICTING_UNITS');
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw new InvalidEvidence('AMBIGUOUS_UNIT');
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
    county_name: 'Habersham',
  };
  return site;
}
function propertyData(a) {
  const latitude = a.lat,
    longitude = a.lng;
  // Sanity check against the rounded-out TIGERweb extent for FIPS 13137.
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    throw new InvalidEvidence('INVALID_COORDINATES');
  if (
    !(
      latitude >= 34.43171 &&
      latitude <= 34.82774 &&
      longitude >= -83.6817 &&
      longitude <= -83.33817
    )
  )
    throw new InvalidEvidence('OUTSIDE_HABERSHAM');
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
    throw new InvalidEvidence('UNSUPPORTED_PROPERTY_TYPE');
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential';
  if (a.year_built !== null) {
    if (
      !Number.isInteger(a.year_built) ||
      !/^[12]\d{3}$/.test(a.year_built) ||
      a.year_built < 1700 ||
      a.year_built > 2026
    )
      throw new InvalidEvidence('INVALID_BUILD_YEAR');
    fields.property_structure_built_year = Number(a.year_built);
  }
  if (a.sqft !== null) {
    if (!Number.isSafeInteger(a.sqft) || a.sqft <= 0)
      throw new InvalidEvidence('INVALID_LIVING_AREA');
    fields.livable_floor_area = String(a.sqft);
  }
  if (
    a.lot_sqft !== null &&
    (!Number.isSafeInteger(a.lot_sqft) || a.lot_sqft < 1)
  )
    throw new InvalidEvidence('INVALID_LOT_AREA');
  return { fields, latitude, longitude };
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
    await link(
      'property_has_address',
      'property',
      await entity('normalized_address', site),
    );
    if (location)
      await link(
        'property_has_location',
        'property',
        await entity('location', location),
      );
    await link(
      'property_has_file',
      'property',
      await entity('file', { name, original_url, file_format: null }),
    );
  }
  return { property, link, entity };
}

// Only explicit evidence failures become record decisions. Host failures propagate.
class InvalidEvidence extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}
class CaptureBusy extends Error {}

function inspect({ input, readCaptureBytes }) {
  const captures = input.captures?.captures;
  if (!Array.isArray(captures) || captures.some((x) => !x?.name))
    throw new InvalidEvidence('INVALID_CAPTURE_LIST');
  const c = captures.find((x) => x.name === 'record');
  const count = captures.find((x) => x.name === 'count');

  function read(capture, name, expected) {
    const request = capture?.request;
    const query = request?.multiValueQueryString;
    if (
      capture?.name !== name ||
      request?.method !== 'GET' ||
      request.url !== url ||
      request.body != null ||
      !query ||
      Object.keys(query).length !== Object.keys(expected).length ||
      Object.entries(expected).some(
        ([k, v]) =>
          !Array.isArray(query[k]) || query[k].length !== 1 || query[k][0] !== v[0],
      )
    )
      throw new InvalidEvidence('CAPTURE_REQUEST_MISMATCH');

    let bytes;
    try {
      bytes = readCaptureBytes(name);
    } catch (error) {
      if (error?.code === 'EAGAIN' || error?.code === 'EBUSY')
        throw new CaptureBusy();
      throw error;
    }
    const text = bytes.toString();
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError)
        throw new InvalidEvidence('INVALID_CAPTURE_JSON');
      throw error;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new InvalidEvidence('INVALID_CAPTURE_BODY');
    return data;
  }

  const q = c?.request?.multiValueQueryString;
  const id = /"parcel_apn"='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1];
  if (!valid(id)) throw new InvalidEvidence('INVALID_PARCEL_QUERY');
  const requested = input.captures.request_identifier;
  if (requested != null && requested !== id)
    throw new InvalidEvidence('PARCEL_ID_MISMATCH');
  const a = select(read(c, 'record', query(id)), id);
  const priced = a.last_sold_price !== null;
  if (captures.length !== (priced ? 2 : 1))
    throw new InvalidEvidence('CAPTURE_COUNT_MISMATCH');
  // Suppress potentially pooled consideration when the same date and amount recur.
  const unique = priced && saleCount(read(count, 'count', countQuery(a))) === 1;
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  const site = siteAddress(a);
  const { fields, latitude, longitude } = propertyData(a);
  if (![true, false, null].includes(a.waterfront))
    throw new InvalidEvidence('INVALID_WATERFRONT_FLAG');
  return {
    c,
    count,
    a,
    site,
    fields,
    unique,
    href,
    latitude,
    longitude,
  };
}

export async function handler(ctx) {
  if (ctx.input.captures?.version != null && ctx.input.captures.version !== 2)
    return ctx.block('UNSUPPORTED_CAPTURE_VERSION');
  let evidence;
  try {
    evidence = inspect(ctx);
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject(error.reason);
    if (error instanceof CaptureBusy) return ctx.retry('CAPTURE_READ_BUSY');
    throw error;
  }
  const docs = ctx.input.capture_documents;
  if (!docs?.record || (evidence.count && !docs.count))
    return ctx.block('EMBED_CAPTURES_REQUIRED');

  const {
    c,
    count,
    a,
    site,
    fields,
    unique,
    href,
    latitude,
    longitude,
  } = evidence;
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
    'RealEstateDataset.com Habersham County GA 2026-12 (CC BY-NC 4.0)',
    href,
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
  if (a.lot_sqft !== null || a.waterfront === true) {
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_type:
          a.lot_sqft === null
            ? null
            : a.lot_sqft > 10890
              ? 'GreaterThanOneQuarterAcre'
              : 'LessThanOrEqualToOneQuarterAcre',
        lot_length_feet: null,
        lot_width_feet: null,
        landscaping_features: null,
        view: a.waterfront === true ? 'Waterfront' : null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
        lot_area_sqft: a.lot_sqft,
        lot_size_acre: a.lot_sqft === null ? null : a.lot_sqft / 43560,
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
        heating_fuel_type: heat === 'Electric' ? 'Electric' : null,
        cooling_system_type: a.central_air === true ? 'CentralAir' : null,
      }),
    );
  }
  if (a.last_sold_date) {
    const sale = { ownership_transfer_date: a.last_sold_date };
    if (unique) sale.purchase_price_amount = a.last_sold_price;
    await link(
      'property_has_sales_history',
      'property',
      await entity('sales_history', sale),
    );
  }
  if (count) {
    const name = 'source_http_request_count';
    const doc = ctx.input.capture_documents?.count;
    await ctx.writeJson(name, count.request);
    await link('source_http_request_has_source_document', name, doc);
    await link('sales_history_has_source_http_request', 'sales_history', name);
  }
}
