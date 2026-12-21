const url = 'https://datasets-server.huggingface.co/filter';
// RealEstateDataset.com, CC BY-NC 4.0. See https://realestatedataset.com/license
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!0+$)(?=\d{3})[A-Z0-9]{12}(?:[A-Z0-9]{2})?$/.test(id);
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'21111\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});
// The mirror includes some out-of-state records under this FIPS.
function supportedPlace(city, zip) {
  return (
    /^[A-Z][A-Z '-]+$/i.test(city.trim()) &&
    /^(?:402\d\d|400(?:14|23|25|27|41|59)|401(?:18|77))$/.test(zip) &&
    !/^(?:UNK|UNKNOWN|NONE|N A|NA|NULL|UNASSIGNED|TBD)$/i.test(city.trim())
  );
}
// Check the reported consideration within the same publisher and county.
// Repeated amounts on one day may reflect a single multi-parcel sale.
function consideration(a) {
  return {
    ...query(a.parcel_apn),
    where: [
      '"county_fips"=\'21111\' AND "last_sold_date"=\'' +
        a.last_sold_date +
        '\' AND "last_sold_price"=' +
        a.last_sold_price,
    ],
  };
}
function unique(data, a) {
  if (
    data.error ||
    !Number.isSafeInteger(data.num_rows_total) ||
    data.num_rows_total < 1 ||
    data.rows?.length !== Math.min(data.num_rows_total, 2) ||
    data.rows.some(
      (x) =>
        x.truncated_cells?.length !== 0 ||
        x.row.county_fips !== '21111' ||
        x.row.last_sold_date !== a.last_sold_date ||
        x.row.last_sold_price !== a.last_sold_price,
    )
  )
    throw invalidSourceRecord;
  if (data.num_rows_total > 1) return false;
  const hit = data.rows[0].row;
  if (Object.keys(a).some((k) => a[k] !== hit[k]))
    throw Error('Inconsistent sale identity');
  return true;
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
    !/^stp_[A-Za-z0-9]+$/.test(a?.id ?? '') ||
    (a.unit != null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '21111' ||
    a.state !== 'KY' ||
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    a.lat < 37.98 ||
    a.lat > 38.41 ||
    a.lng < -85.98 ||
    a.lng > -85.39 ||
    /\b(?:UNKNOWN|TBD|NONE|UNASSIGNED|UNNAMED|REDACTED|UNAVAILABLE)\b/i.test(
      a.street,
    ) ||
    typeof a.street !== 'string' ||
    !/^[1-9]\d*[a-z]? +[a-z0-9]/i.test(a.street.trim()) ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !supportedPlace(a.city, a.zip) ||
    !Object.hasOwn(a, 'unit')
  )
    throw Error(
      'Missing, truncated, ambiguous or conflicting Jefferson property record',
    );
  const date = a.last_sold_date,
    price = a.last_sold_price;
  if (date === null && price === null) return a;
  if (
    typeof date !== 'string' ||
    date < '1800-01-01' ||
    date === '1899-12-30' ||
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
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Plz Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    PKY: 'Pkwy',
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
function address(number, pre, name, type, post, unit, city, zip, state = 'KY') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:KY |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:KY |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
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
  const captures = ctx.input.captures.captures;
  const c = captures.find((x) => x.name === 'record');
  const q = c?.request?.multiValueQueryString;
  const id = /"parcel_apn"='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1];
  const expected = query(id);
  if (
    !id ||
    c.name !== 'record' ||
    c.request.method !== 'GET' ||
    c.request.url !== url ||
    c.request.body != null ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) =>
        !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw invalidSourceRecord;
  const a = select(JSON.parse(ctx.readCaptureBytes(c.name).toString()), id);
  let uniquePrice = false;
  if (captures.length !== (a.last_sold_price === null ? 1 : 2))
    throw invalidSourceRecord;
  if (a.last_sold_price !== null) {
    const r = captures.find((x) => x.name === 'consideration')?.request;
    const proof = consideration(a);
    if (
      r?.method !== 'GET' ||
      r.url !== url ||
      r.body != null ||
      Object.keys(r.multiValueQueryString).length !==
        Object.keys(proof).length ||
      Object.keys(proof).some(
        (k) =>
          JSON.stringify(proof[k]) !==
          JSON.stringify(r.multiValueQueryString[k]),
      )
    )
      throw Error('Unexpected consideration query');
    uniquePrice = unique(
      JSON.parse(ctx.readCaptureBytes('consideration').toString()),
      a,
    );
    await ctx.writeJson('source_http_request_check', r);
  }
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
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
    county_name: 'Jefferson',
  };
  const latitude = a.lat,
    longitude = a.lng;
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
  if (!Object.hasOwn(types, a.property_type))
    throw Error('Unsupported property type');
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential';
  if (a.year_built !== null) {
    if (
      !/^[12]\d{3}$/.test(a.year_built) ||
      Number(a.year_built) < 1600 ||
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
    'RealEstateDataset.com Jefferson KY 2026-12, normalized (https://creativecommons.org/licenses/by-nc/4.0/)',
    href,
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
        lot_type: null,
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
        cooling_system_type: a.central_air === true ? 'CentralAir' : null,
      }),
    );
  }
  if (a.last_sold_date === null) return;
  const sale = { ownership_transfer_date: a.last_sold_date };
  if (uniquePrice) sale.purchase_price_amount = a.last_sold_price;
  await link(
    'property_has_sales_history',
    'property',
    await entity('sales_history', sale),
  );
  if (a.last_sold_price !== null) {
    await link(
      'source_http_request_has_source_document',
      'source_http_request_check',
      ctx.input.capture_documents.consideration,
    );
    await link(
      'sales_history_has_source_http_request',
      'sales_history',
      'source_http_request_check',
    );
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
