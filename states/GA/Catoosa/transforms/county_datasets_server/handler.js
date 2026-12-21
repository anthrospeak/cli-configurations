const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Selected parcels, normalized situs and categories, withheld ambiguous prices.
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!0+$)(?:\d{4}[A-Za-z0-9]|[A-Z]\d{4})\d{3}(?:[A-Za-z0-9]{1,3})?$/.test(id);
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13047\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
// Count only. Do not download other parcels or use the result to add any facts.
function countQuery(a) {
  return {
    dataset: [dataset],
    config: ['default'],
    split: ['train'],
    where: [
      `"county_fips"='13047' AND "last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`,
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
    throw Error('Missing or conflicting sale count');
  return data.num_rows_total;
}
// Reject conflicting place codes. Never supply either field from the other.
function supportedPlace(city, zip) {
  const codes = {
    RINGGOLD: ['30736'],
    ROSSVILLE: ['30741'],
    'FORT OGLETHORPE': ['30742'],
    'FT OGLETHORPE': ['30742'],
    'TUNNEL HILL': ['30755'],
    'ROCK SPRING': ['30739'],
    CHICKAMAUGA: ['30707'],
    GRAYSVILLE: ['30726'],
    COHUTTA: ['30710'],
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
    result.truncated_cells?.length !== 0 ||
    !Array.isArray(data.rows) ||
    !/^stp_[A-Za-z0-9]+$/.test(a?.id ?? '') ||
    (a.unit != null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '13047' ||
    a.state !== 'GA' ||
    typeof a.street !== 'string' ||
    !/^[1-9]\d*[a-z]? +[a-z0-9]/i.test(a.street.trim()) ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !supportedPlace(a.city, a.zip) ||
    typeof a.id !== 'string' ||
    !Array.isArray(result.truncated_cells) ||
    !['unit', 'property_type', 'year_built', 'sqft', 'lot_sqft', 'heating_type',
      'central_air', 'last_sold_date', 'last_sold_price'].every(k => Object.hasOwn(a, k)) ||
    ![null, true, false].includes(a.central_air) ||
    !['pool', 'garage', 'waterfront', 'fireplace', 'basement'].every(
      k => [null, true, false].includes(a[k])
    )
  )
    throw Error(
      'Missing, truncated, ambiguous or conflicting Catoosa property record',
    );
  const date = a.last_sold_date,
    price = a.last_sold_price;
  if (date === null && price === null) return a;
  if (
    typeof date !== 'string' ||
    date < '1800-01-01' ||
    ['1899-12-30', '1900-01-01'].includes(date) ||
    date > '2026-06-03' || // Last eligible sale in release 2026-12.
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (price !== null && (!Number.isSafeInteger(price) || price <= 0))
  )
    throw invalidSourceRecord;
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
    !/[A-Z]/.test(name) || /\b(?:RD|CT|LN|DR|AVE|ST|HWY|WAY|CIR|PL|TRL) +\d/.test(name) ||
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
    throw invalidSourceRecord;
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

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line))
    throw Error('Ambiguous highway or unit number');
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (/^[A-Z]-[A-Z]$|^\d+-\d+$/.test(unit || inline?.[1] || ''))
    throw invalidSourceRecord;
  if (inline && separate && inline[1] !== unit)
    throw invalidSourceRecord;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalidSourceRecord;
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
    county_name: 'Catoosa',
  };
  const latitude = a.lat,
    longitude = a.lng;
  // Sanity check against the rounded-out Catoosa County extent.
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    throw invalidSourceRecord;
  if (
    !(
      latitude >= 34.76 &&
      latitude <= 35.01 &&
      longitude >= -85.28 &&
      longitude <= -84.97
    )
  )
    throw invalidSourceRecord;
  return { site, latitude, longitude };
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
    if (!doc) throw Error('Missing embedded record');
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

async function mapPreparedRecord(ctx) {
  function read(c, name, expected) {
    const q = c?.request?.multiValueQueryString;
    if (
      c?.name !== name ||
      c.request?.method !== 'GET' ||
      c.request.url !== url ||
      c.request.body != null ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(
        (k) =>
          !Array.isArray(q[k]) ||
          q[k].length !== 1 ||
          q[k][0] !== expected[k][0],
      )
    )
      throw Error('Unexpected Catoosa property capture');
    return JSON.parse(ctx.readCaptureBytes(name).toString());
  }
  const captures = ctx.input.captures.captures;
  const c = captures.find((x) => x.name === 'record'),
    count = captures.find((x) => x.name === 'count');
  const q = c?.request?.multiValueQueryString;
  const id = /"parcel_apn"='([A-Za-z0-9]+)'$/.exec(q?.where?.[0])?.[1];
  if (!valid(id)) throw invalidSourceRecord;
  const a = select(read(c, 'record', query(id)), id);
  const priced = a.last_sold_price !== null;
  if (captures.length !== (priced ? 2 : 1))
    throw invalidSourceRecord;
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
  if (
    typeof a.property_type !== 'string' ||
    !Object.hasOwn(types, a.property_type)
  )
    throw Error('Unsupported property type');
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential';
  if (a.year_built !== null) {
    if (
      !Number.isInteger(a.year_built) ||
      !/^[12]\d{3}$/.test(a.year_built) ||
      a.year_built < 1700 ||
      Number(a.year_built) > 2026
    )
      throw Error('Invalid construction year');
    fields.property_structure_built_year = Number(a.year_built);
  }
  if (a.sqft !== null) {
    if (!Number.isSafeInteger(a.sqft) || a.sqft < 10)
      throw Error('Invalid living area');
    fields.livable_floor_area = String(a.sqft);
  }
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
    'RealEstateDataset.com Catoosa County GA 2026-12 (CC BY-NC 4.0)',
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
  if (a.lot_sqft !== null) {
    if (!Number.isSafeInteger(a.lot_sqft) || a.lot_sqft < 1)
      throw Error('Invalid lot area');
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
        ...(heat === 'Electric' ? { heating_fuel_type: 'Electric' } : {}),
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
    if (!doc) throw Error('Missing embedded sale count');
    await ctx.writeJson(name, count.request);
    await link('source_http_request_has_source_document', name, doc);
    await link('sales_history_has_source_http_request', 'sales_history', name);
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
