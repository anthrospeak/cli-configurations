// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Selected Oconee parcels, normalized sites and classifications. No allocated prices.
const url = 'https://datasets-server.huggingface.co/filter';
const dataset = 'realestatedataset/us-property-records';

// Oconee map and lot fields may have padding. Keep the supplied spelling first
// in the single request. Never combine rows or rewrite the returned identifier.
function valid(id) {
  return typeof id === 'string' &&
    /^(?:[A-Z]\d{2}[A-Z]{0,2}\d{3}[A-Z0-9]{0,3}|[A-Z] \d{2}(?: {1,2}|[A-Z] |[A-Z]{2})\d{3}(?: ?[A-Z0-9]{1,3})?)$/.test(id);
}
function spellings(id) {
  return id.includes(' ') ? [id, id.replaceAll(' ', '')] : [id];
}
function query(id) {
  const parcel = spellings(id).map(apn => `"parcel_apn"='${apn}'`).join(' OR ');
  return {
    dataset: [dataset], config: ['default'], split: ['train'],
    where: [`"county_fips"='13219' AND (${parcel})`], length: ['2'],
  };
}
function select(data, id) {
  const hit = data?.rows?.[0];
  const row = hit?.row;
  if (!row || data.error || data.num_rows_total !== 1 ||
      !Array.isArray(data.rows) || data.rows.length !== 1 ||
      !Array.isArray(hit.truncated_cells) || hit.truncated_cells.length ||
      (data.dataset != null && data.dataset !== dataset) ||
      (data.config != null && data.config !== 'default') ||
      (data.split != null && data.split !== 'train') ||
      typeof row.id !== 'string' || !/^stp_[A-Za-z0-9]+$/.test(row.id) ||
      row.county_fips !== '13219' || row.state !== 'GA' ||
      !spellings(id).includes(row.parcel_apn)) return null;
  return row;
}

const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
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
    throw bad;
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
  const line = clean(a.street);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line))
    throw bad;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw bad;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw bad;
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
    county_name: 'Oconee',
  };
  return site;
}
function propertyData(a) {
  const latitude = a.lat,
    longitude = a.lng;
  // Sanity check against the rounded-out TIGERweb extent for FIPS 13219.
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    throw bad;
  if (
    !(
      latitude >= 33.69830 &&
      latitude <= 33.96592 &&
      longitude >= -83.64704 &&
      longitude <= -83.27593
    )
  )
    throw bad;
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
    throw bad;
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential';
  if (a.year_built !== null) {
    if (
      !Number.isInteger(a.year_built) ||
      !/^[12]\d{3}$/.test(a.year_built) ||
      a.year_built > 2026
    )
      throw bad;
    fields.property_structure_built_year = a.year_built;
  }
  if (a.sqft !== null) {
    if (!Number.isSafeInteger(a.sqft) || a.sqft <= 0)
      throw bad;
    fields.livable_floor_area = String(a.sqft);
  }
  if (
    a.lot_sqft !== null &&
    (!Number.isSafeInteger(a.lot_sqft) || a.lot_sqft < 1)
  )
    throw bad;
  return { fields, latitude, longitude };
}
function writer({ writeRelationship, writeJson, input }, capture) {
  const req = 'source_http_request';
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  async function entity(type, data) {
    const name = type;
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

const bad = Symbol('invalid');
function readRecord(ctx) {
  const meta = ctx.input?.captures;
  if (!Array.isArray(meta?.captures)) return ctx.block('UNSUPPORTED_ARCHIVE');
  const capture = meta.captures[0];
  const request = capture?.request;
  const q = request?.multiValueQueryString;
  const id = /"parcel_apn"='([A-Z0-9 ]+)'/.exec(q?.where?.[0])?.[1];
  if (meta.captures.length !== 1 || capture?.name !== 'record' ||
      request?.url !== url || request.method !== 'GET' || request.body != null ||
      !valid(id) || (meta.request_identifier != null && meta.request_identifier !== id)) {
    return ctx.reject('INVALID_CAPTURE');
  }
  const expected = query(id);
  if (Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) ||
        q[k].length !== 1 || q[k][0] !== expected[k][0])) {
    return ctx.reject('INVALID_PARCEL_QUERY');
  }
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0])
        .replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/%20/g, '+'))
      .join('&');
  if (meta.sourceUrl !== href) return ctx.reject('CONFLICTING_SOURCE_URL');
  const bytes = ctx.readCaptureBytes('record');
  let data;
  try {
    data = JSON.parse(bytes.toString());
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_JSON');
    throw error;
  }
  const a = select(data, id);
  if (!a) return ctx.reject('MISSING_OR_AMBIGUOUS_PARCEL');
  if (!ctx.input.capture_documents?.record) return ctx.block('EMBED_CAPTURES_REQUIRED');
  // Check the source city and ZIP together. Never populate one using the other.
  const places = {
    ATHENS: ['30605', '30606'],
    BOGART: ['30622'],
    WATKINSVILLE: ['30677'],
    STATHAM: ['30666'],
    BISHOP: ['30621'],
    FARMINGTON: ['30638'],
    'HIGH SHOALS': ['30645'],
    'NORTH HIGH SHOALS': ['30645'],
    'GOOD HOPE': ['30641'],
  };
  if (typeof a.street !== 'string' || /[\r\n]/.test(a.street) ||
      typeof a.city !== 'string' || typeof a.zip !== 'string' ||
      !places[clean(a.city)]?.includes(a.zip) ||
      (a.unit !== null && typeof a.unit !== 'string') ||
      ![true, false, null].includes(a.central_air) ||
      (a.heating_type !== null && typeof a.heating_type !== 'string')) {
    return ctx.reject('INVALID_SITE_OR_FIELDS');
  }
  const date = a.last_sold_date;
  if (!(date === null && a.last_sold_price === null) &&
      (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
       date < '1800-01-01' || date > '2026-06-03' ||
       ['1899-12-30', '1900-01-01'].includes(date) ||
       !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) {
    return ctx.reject('INVALID_TRANSFER_DATE');
  }
  try {
    return { capture, href, a, site: siteAddress(a), ...propertyData(a) };
  } catch (error) {
    if (error === bad) return ctx.reject('INVALID_PROPERTY_EVIDENCE');
    throw error;
  }
}

export async function handler(ctx) {
  const record = readRecord(ctx);
  if (!record?.capture) return record;
  const { capture, href, a, site, fields, latitude, longitude } = record;
  // Attach each mapped column to its original scalar in the embedded capture.
  const trace = (entity, field, key) =>
    ctx.map('record', ['rows', 0, 'row', key], {entity, field});
  trace('property', 'parcel_identifier', 'parcel_apn');
  trace('property', 'property_type', 'property_type');
  if (fields.property_usage_type) trace('property', 'property_usage_type', 'property_type');
  if (a.sqft !== null) trace('property', 'livable_floor_area', 'sqft');
  if (a.year_built !== null) trace('property', 'property_structure_built_year', 'year_built');
  for (const key of ['street_number', 'street_name', 'street_suffix_type',
                     'street_pre_directional_text', 'street_post_directional_text', 'route_number']) {
    if (site[key]) trace('normalized_address', key, 'street');
  }
  if (site.unit_identifier) trace('normalized_address', 'unit_identifier', clean(a.unit) ? 'unit' : 'street');
  trace('normalized_address', 'city_name', 'city');
  trace('normalized_address', 'state_code', 'state');
  trace('normalized_address', 'postal_code', 'zip');
  trace('normalized_address', 'county_name', 'county_fips');
  trace('location', 'latitude', 'lat');
  trace('location', 'longitude', 'lng');
  if (a.last_sold_date) trace('sales_history', 'ownership_transfer_date', 'last_sold_date');
  trace('geometry', 'latitude', 'lat');
  trace('geometry', 'longitude', 'lng');
  trace('parcel', 'parcel_identifier', 'parcel_apn');
  if (a.lot_sqft !== null) {
    trace('lot', 'lot_area_sqft', 'lot_sqft');
    trace('lot', 'lot_type', 'lot_sqft');
  }
  const { property, entity, link } = writer(ctx, capture);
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
    'RealEstateDataset.com Oconee County GA 2026-12 (CC BY-NC 4.0)',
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
  // Forced air alone does not establish fuel or a central system.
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
  if (heat) trace('utility', 'heating_system_type', 'heating_type');
  if (a.central_air === true) trace('utility', 'cooling_system_type', 'central_air');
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
  // The index reports only the latest eligible transfer. It does not document
  // parcel-level allocation of the consideration.
  if (a.last_sold_date) {
    const sale = await entity('sales_history', {ownership_transfer_date: a.last_sold_date});
    await link('property_has_sales_history', 'property', sale);
  }
}
