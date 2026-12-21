// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one Salt Lake PIN, normalize the situs and omit ambiguous sale amounts.
const url = 'https://realestatedataset.com/data/latest/county=49035.csv';
const header =
  'id,street,unit,city,state,zip,lat,lng,parcel_apn,county_fips,property_type,beds,baths,sqft,lot_sqft,year_built,heating_type,central_air,pool,garage,waterfront,fireplace,basement,last_sold_price,last_sold_date';
const valid = (id) => typeof id === 'string' && /^(?!0{14}$)\d{14}$/.test(id);

// In this release each CSV record occupies one line. Parse quoted commas
// and escaped quotes before comparing the APN, including duplicate rows.
function parse(line) {
  const fields = [];
  const cell = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y;
  for (;;) {
    const m = cell.exec(line);
    if (!m) throw Error('Invalid CSV quoting');
    fields.push(m[1] === undefined ? m[2] : m[1].replaceAll('""', '"'));
    if (!m[3]) break;
  }
  const keys = header.split(',');
  if (fields.length !== keys.length)
    throw Error('Unexpected Salt Lake CSV columns');
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]));
}

// Check the reported locality and ZIP together. Do not backfill from either.
const places = {
  'SALT LAKE CITY': [
    '84101',
    '84102',
    '84103',
    '84104',
    '84105',
    '84106',
    '84107',
    '84108',
    '84109',
    '84111',
    '84112',
    '84113',
    '84115',
    '84116',
    '84117',
    '84118',
    '84119',
    '84120',
    '84121',
    '84123',
    '84124',
    '84128',
    '84129',
    '84130',
    '84132',
    '84138',
    '84148',
    '84150',
    '84151',
    '84180',
  ],
  SANDY: ['84070', '84092', '84093', '84094'],
  MAGNA: ['84044'],
  MURRAY: ['84107', '84121', '84123'],
  TAYLORSVILLE: ['84118', '84119', '84123', '84129'],
  MILLCREEK: ['84106', '84107', '84109', '84117', '84124'],
  BLUFFDALE: ['84065'],
  DRAPER: ['84020'],
  'COTTONWOOD HEIGHTS': ['84121', '84093', '84047'],
  HOLLADAY: ['84117', '84121', '84124'],
  'SOUTH SALT LAKE': ['84106', '84115', '84119'],
  'SOUTH JORDAN': ['84009', '84095'],
  'WEST JORDAN': ['84081', '84084', '84088'],
  RIVERTON: ['84065', '84096'],
  'WEST VALLEY CITY': ['84118', '84119', '84120', '84128'],
  'WEST VALLEY': ['84119', '84120', '84128'],
  KEARNS: ['84118'],
  HERRIMAN: ['84065', '84096'],
  MIDVALE: ['84047'],
  'WHITE CITY': ['84094'],
  ALTA: ['84092'],
  BRIGHTON: ['84121'],
  'EMIGRATION CANYON': ['84108'],
  COPPERTON: ['84006'],
  'BINGHAM CANYON': ['84006'],
  GRANITE: ['84092'],
  'LITTLE COTTONWOOD CANYON': ['84092'],
  'BIG COTTONWOOD CANYON': ['84121'],
  'MOUNT OLYMPUS': ['84124'],
  'SALT LAKE': [
    '84101',
    '84102',
    '84103',
    '84104',
    '84105',
    '84106',
    '84107',
    '84108',
    '84109',
    '84111',
    '84115',
    '84116',
    '84117',
    '84118',
    '84119',
    '84120',
    '84121',
    '84123',
    '84124',
    '84128',
    '84129',
  ],
};
function supportedPlace(city, zip) {
  return places[city]?.includes(zip);
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  if (
    !valid(id) ||
    csv.length !== 65830121 ||
    !csv.startsWith(header + '\n') ||
    !csv.endsWith('\n')
  )
    throw invalidSourceRecord;
  let a;
  for (
    let pos = csv.indexOf(id);
    pos !== -1;
    pos = csv.indexOf(id, pos + id.length)
  ) {
    const line = csv.slice(
      csv.lastIndexOf('\n', pos) + 1,
      csv.indexOf('\n', pos),
    );
    const row = parse(line);
    if (row.parcel_apn?.trim() !== id) continue;
    if (a || row.parcel_apn !== id) throw invalidSourceRecord;
    a = row;
  }
  if (
    !a ||
    !/^stp_[a-z0-9]+$/i.test(a.id) ||
    a.county_fips !== '49035' ||
    a.state !== 'UT' ||
    ![
      'single_family',
      'townhouse',
      'multi_family',
      'manufactured',
      'apartment',
      'condo',
      'land',
    ].includes(a.property_type) ||
    !supportedPlace(clean(a.city), a.zip)
  )
    throw invalidSourceRecord;
  for (const k of [
    'lat',
    'lng',
    'lot_sqft',
    'sqft',
    'year_built',
    'last_sold_price',
  ]) {
    if (a[k] === null) continue;
    if (
      !(/^(?:lat|lng)$/.test(k) ? /^-?\d+(?:\.\d+)?$/ : /^[1-9]\d*$/).test(a[k])
    )
      throw Error('Invalid ' + k);
    a[k] = Number(a[k]);
    if (!Number.isFinite(a[k]) || Math.abs(a[k]) > Number.MAX_SAFE_INTEGER)
      throw Error('Invalid ' + k);
  }
  if (!(a.lat > 40.4 && a.lat < 40.93 && a.lng > -112.31 && a.lng < -111.54))
    throw Error('Inconsistent Salt Lake coordinates');
  const d = a.last_sold_date;
  if (d === null && a.last_sold_price === null) return a;
  if (
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    d < '1800-01-01' ||
    ['1899-12-30', '1900-01-01', '1970-01-01'].includes(d) ||
    d > '2026-06-03' ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw invalidSourceRecord;
  // The last two columns are integer USD and ISO date. Even a duplicate
  // without a PIN can indicate that the consideration is shared.
  if (a.last_sold_price !== null) {
    const pair = ',' + a.last_sold_price + ',' + d + '\n';
    const first = csv.indexOf(pair);
    if (first < 0 || csv.indexOf(pair, first + 1) >= 0)
      a.last_sold_price = null;
  }
  return a;
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    WAY: 'Way',
    TERRACE: 'Ter',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'UT') {
  const grid = /^[1-9]\d{0,4}$/.test(name) && /^[NSEW]$/.test(post) && !type;
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (!/[A-Z]/.test(name) && !grid) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type &&
      !grid &&
      !/^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (
    typeof a.street !== 'string' ||
    typeof a.city !== 'string' ||
    !Object.hasOwn(places, clean(a.city))
  )
    throw invalidSourceRecord;
  if (/[,;&/]|[\r\n]/.test(a.street))
    throw invalidSourceRecord;
  const line = clean(a.street).replace(/\.(?= |$)/g, '');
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
  if (['condo', 'apartment'].includes(a.property_type) && !unit && !inline)
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length >= 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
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
    county_name: 'Salt Lake',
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
    // The request schema requires escaping '=' in the path. Replay with
    // decodeURIComponent(request.url), or use the literal file.original_url.
    await writeJson(req, {
      ...capture.request,
      url: capture.request.url.replace('=', '%3D'),
    });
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
  const [c, ...extra] = ctx.input.captures.captures;
  const id = /^parcel-(\d{14})$/.exec(c?.name)?.[1]?.toUpperCase();
  if (
    extra.length ||
    !valid(id) ||
    c.type !== 'csv' ||
    c.path !== 'captures/' + c.name + '.csv' ||
    c.request?.method !== 'GET' ||
    c.request.url !== url ||
    Object.keys(c.request).length !== 2
  )
    throw invalidSourceRecord;
  const a = select(await ctx.readCapture(c.name), id);
  const site = siteOf(a);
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
    if (!/^[12]\d{3}$/.test(a.year_built) || Number(a.year_built) > 2026)
      throw Error('Invalid construction year');
    fields.property_structure_built_year = Number(a.year_built);
  }
  if (a.sqft !== null) {
    if (!/^[1-9]\d+$/.test(a.sqft)) throw Error('Invalid living area');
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
    'RealEstateDataset.com Salt Lake County UT 2026-12 (CC BY-NC 4.0)',
    url,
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
  if (heat || a.central_air === 'true') {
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
        cooling_system_type: a.central_air === 'true' ? 'CentralAir' : null,
      }),
    );
  }
  if (a.last_sold_date) {
    const sale = { ownership_transfer_date: a.last_sold_date };
    if (a.last_sold_price !== null)
      sale.purchase_price_amount = a.last_sold_price;
    await link(
      'property_has_sales_history',
      'property',
      await entity('sales_history', sale),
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
