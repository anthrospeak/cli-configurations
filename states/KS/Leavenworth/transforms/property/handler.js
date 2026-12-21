// RealEstateDataset.com, U.S. Property Records, release 2026-12, CC BY-NC 4.0.
// https://realestatedataset.com/license — noncommercial use with attribution.
// The mirror has partial coverage. Never infer absence of sales from a miss.
const url = 'https://datasets-server.huggingface.co/filter';
const dataset = 'realestatedataset/us-property-records';
// Some snapshot APNs include the Kansas county prefix. Always use the exact input.
const valid = (id) => typeof id === 'string' && /^(?:052)?(?!0+$)\d{16}$/.test(id);
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'20103\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
});

function validRecord(data, id) {
  const result = data?.rows?.[0],
    a = result?.row;
  const columns =
    'id street unit city state zip lat lng parcel_apn county_fips property_type beds baths sqft lot_sqft year_built heating_type central_air pool garage waterfront fireplace basement last_sold_price last_sold_date'.split(
      ' ',
    );
  return (
    !data?.error &&
    Array.isArray(data?.rows) &&
    data.rows.length === 1 &&
    data.num_rows_total === 1 &&
    Array.isArray(result?.truncated_cells) &&
    result.truncated_cells.length === 0 &&
    (data.dataset == null || data.dataset === dataset) &&
    (data.config == null || data.config === 'default') &&
    (data.split == null || data.split === 'train') &&
    Array.isArray(data.features) &&
    data.features.length === columns.length &&
    columns.every((k) => data.features.some((f) => f?.name === k) && Object.hasOwn(a ?? {}, k)) &&
    Object.keys(a).length === columns.length &&
    typeof a.id === 'string' &&
    /^stp_[A-Za-z0-9]+$/.test(a.id) &&
    a.parcel_apn === id &&
    a.county_fips === '20103' &&
    a.state === 'KS'
  );
}

const capture = 'record';
const requestId = (q) => /"parcel_apn"='(\d+)'$/.exec(q?.where?.[0])?.[1];
const clean = (x) => (typeof x === 'string' ? x.trim().toUpperCase().replace(/\s+/g, ' ') : '');
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const suffixes =
  'St Rd Ave Ln Dr Ct Cir Ter Blvd Way Pl Hwy Trl Pkwy Sq Loop Run Xing Row Hts Plz Pt Aly Cv Pike Rdg Grv Mnr Park Walk Lk Trce Path Ext Byp Crk'.split(
    ' ',
  );
function suffix(word) {
  const names = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    TERRACE: 'TER',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    HIGHWAY: 'HWY',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
  };
  return suffixes.find((s) => s.toUpperCase() === (names[word] || word));
}
function address(street, city, state, zip, separate = null) {
  const line = clean(street);
  const place = clean(city);
  const postal = /^(66\d{3})(?:-(\d{4}))?$/.exec(zip);
  const invalid =
    /\b(?:UNKNOWN|UNK|NONE|NULL|VACANT|UNASSIGNED|NO ADDRESS|UNNAMED|TBD|NOT AVAILABLE|WITHHELD|REDACTED|MISSING|PO BOX|P O BOX|UNAVAILABLE|NA|MULTIPLE|VARIOUS|UNDETERMINED|NOT PROVIDED|TEST|X+)\b/;
  if (
    state !== 'KS' ||
    typeof zip !== 'string' ||
    !postal ||
    !/^[A-Z][A-Z '-]+$/.test(place) ||
    invalid.test(place) ||
    invalid.test(line.replaceAll('.', '')) ||
    /[\r\n]/.test(street) ||
    /\b(?:HWY|HIGHWAY|ROUTE) #/.test(line)
  )
    return null;
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |LOT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  if (separate !== null && typeof separate !== 'string') return null;
  const extra = clean(separate);
  if (extra && !/^(?:UNIT |SUITE |STE |APT |LOT |# ?)?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(extra))
    return null;
  const unit = marker.exec(extra)?.[1] || extra || inline?.[1] || null;
  if (
    (inline && inline[1] !== unit) ||
    (unit && (/^(?:0+|UNIT|APT|STE|SUITE|LOT|BLDG)$/.test(unit) || invalid.test(unit)))
  )
    return null;
  const words = line.replace(marker, '').split(' ');
  const number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : null;
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : null;
  const type = suffix(words.at(-1));
  if (type) words.pop();
  const name = words.join(' ');
  const route = /^(?:(?:KS|US|STATE|COUNTY) )?(?:HWY|HIGHWAY|ROUTE|ROAD) (\d+[A-Z]?)$/.exec(name);
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|REAR|FLOOR|AND|OR|PARCEL|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (!route && /\b\d+\b/.test(name)) ||
    (!type && !route && name !== 'BROADWAY')
  )
    return null;
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: type ?? null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: route?.[1] ?? null,
    city_name: place,
    state_code: state,
    postal_code: postal[1],
    plus_four_postal_code: postal[2] ?? null,
    county_name: 'Leavenworth',
    country_code: 'US',
  };
}

export async function handler(ctx) {
  const archive = ctx.input?.captures,
    list = archive?.captures;
  if (!Array.isArray(list) || list.length !== 1 || list[0]?.name !== capture)
    return ctx.reject('INVALID_CAPTURE_SET');
  const request = list[0].request,
    q = request?.multiValueQueryString;
  const id = requestId(q);
  if (
    !valid(id) ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url'
  )
    return ctx.reject('INVALID_REQUEST');
  if (archive.request_identifier != null && archive.request_identifier !== id)
    return ctx.reject('CONFLICTING_REQUEST_ID');
  const expected = query(id);
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    return ctx.reject('INVALID_QUERY');
  if (!ctx.input.capture_documents?.[capture]) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const body = await ctx.readCapture(capture);
  let data;
  try {
    data = JSON.parse(body);
  } catch (e) {
    if (e instanceof SyntaxError) return ctx.reject('INVALID_CAPTURE_JSON');
    throw e;
  }
  if (data?.error && [429, 502, 503, 504].includes(data.error.code ?? data.status))
    return ctx.retry('SOURCE_TEMPORARILY_UNAVAILABLE');
  return transform(ctx, request, id, data);
}
async function publish(ctx, request, property, site, location, name) {
  const req = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  async function entity(type, fields, index = '') {
    const key = type + index;
    await ctx.writeJson(key, fields);
    await link(type + '_has_source_http_request', key, req);
    return key;
  }
  const href =
    url +
    '?' +
    Object.entries(request.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  await ctx.writeJson(req, request);
  await link('source_http_request_has_source_document', req, ctx.input.capture_documents[capture]);
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link('property_has_location', 'property', await entity('location', location));
  await link(
    'property_has_file',
    'property',
    await entity('file', { name, original_url: href, file_format: null }),
  );
  return { link, entity };
}

async function transform(ctx, request, id, data) {
  if (!validRecord(data, id)) return ctx.reject('INVALID_PROPERTY_RECORD');
  const a = data.rows[0].row;
  const site = address(a.street, a.city, a.state, a.zip, a.unit);
  if (!site) return ctx.reject('INVALID_SITUS');
  const latitude = a.lat,
    longitude = a.lng;
  // Rounded out to the published parcel layer extent in WGS84.
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 38.94 ||
    latitude > 39.43 ||
    longitude < -95.2 ||
    longitude > -94.76
  )
    return ctx.reject('INVALID_COORDINATES');
  const date = a.last_sold_date;
  if (
    date !== null &&
    (typeof date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date < '1800-01-01' ||
      date > '2026-06-03' ||
      ['1899-12-30', '1900-01-01'].includes(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date)
  )
    return ctx.reject('INVALID_SALE_DATE');
  if (date === null && a.last_sold_price !== null) return ctx.reject('PRICE_WITHOUT_DATE');
  if (
    ![true, false, null].includes(a.central_air) ||
    (a.heating_type !== null && typeof a.heating_type !== 'string')
  )
    return ctx.reject('INVALID_UTILITY');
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
    return ctx.reject('UNSUPPORTED_PROPERTY_TYPE');
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential';
  if (a.year_built !== null) {
    if (
      !Number.isInteger(a.year_built) ||
      !/^[12]\d{3}$/.test(a.year_built) ||
      Number(a.year_built) > 2026
    )
      return ctx.reject('INVALID_CONSTRUCTION_YEAR');
    fields.property_structure_built_year = Number(a.year_built);
  }
  if (a.sqft !== null) {
    if (!Number.isSafeInteger(a.sqft) || a.sqft <= 0) return ctx.reject('INVALID_LIVING_AREA');
    fields.livable_floor_area = String(a.sqft);
  }
  if (a.lot_sqft !== null && (!Number.isSafeInteger(a.lot_sqft) || a.lot_sqft < 1))
    return ctx.reject('INVALID_LOT_AREA');
  // The snapshot has no parcel allocation evidence. Publish only the transfer date.
  const trace = (key, entity, field) =>
    ctx.map('record', ['rows', 0, 'row', key], { entity, field });
  trace('parcel_apn', 'property', 'parcel_identifier');
  trace('property_type', 'property', 'property_type');
  if (fields.property_usage_type) trace('property_type', 'property', 'property_usage_type');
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
  if (site.unit_identifier && !clean(a.unit))
    trace('street', 'normalized_address', 'unit_identifier');
  if (clean(a.unit)) trace('unit', 'normalized_address', 'unit_identifier');
  trace('city', 'normalized_address', 'city_name');
  trace('state', 'normalized_address', 'state_code');
  trace('zip', 'normalized_address', 'postal_code');
  trace('lat', 'location', 'latitude');
  trace('lng', 'location', 'longitude');
  if (a.last_sold_date) trace('last_sold_date', 'sales_history', 'ownership_transfer_date');

  const { entity, link } = await publish(
    ctx,
    request,
    fields,
    site,
    { latitude, longitude, lot: null, block: null, section: null, range: null, township: null },
    'RealEstateDataset.com Leavenworth County KS 2026-12. Selected fields, normalized site, prices omitted. CC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/',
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
