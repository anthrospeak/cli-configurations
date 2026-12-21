// Utah State Auditor Utah County 2024. Select one parcel and normalize its situs and roll values.
const url =
  'https://services7.arcgis.com/Xf8ajQakBYWLHVD1/arcgis/rest/services/all_parcels_2024/FeatureServer/0/query';
const title = 'Utah State Auditor Utah County 2024';
const valid = (id) => typeof id === 'string' && /^(?!000000000)\d{9}$/.test(id);
const query = (id) => ({
  where: ["county='Utah County' AND clean_id='" + id.replace(/^0+/, '') + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
const places = {
  "ALPINE": true,
  "AMERICAN FORK": true,
  "BENJAMIN": true,
  "CEDAR FORT": true,
  "CEDAR HILLS": true,
  "CEDAR VALLEY": true,
  "DRAPER": true,
  "EAGLE MOUNTAIN": true,
  "ELBERTA": true,
  "ELK RIDGE": true,
  "FAIRFIELD": true,
  "GENOLA": true,
  "GOSHEN": true,
  "HIGHLAND": true,
  "LAKE SHORE": true,
  "LEHI": true,
  "LINDON": true,
  "MAPLETON": true,
  "OREM": true,
  "PAYSON": true,
  "PLEASANT GROVE": true,
  "PROVO": true,
  "SALEM": true,
  "SANTAQUIN": true,
  "SARATOGA SPRINGS": true,
  "SPANISH FORK": true,
  "SPRING LAKE": true,
  "SPRINGVILLE": true,
  "SUNDANCE": true,
  "VINEYARD": true,
  "WOODLAND HILLS": true
};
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
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
    .replace(/\b(NORTH|SOUTH|EAST|WEST)$/, word => word[0]);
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
    county_name: 'Utah',
  };
}

function point(x, y) {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x > -112.3 &&
    x < -111.0 &&
    y > 39.75 &&
    y < 40.65
  );
}
function unpack(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw invalidSourceRecord;
  const first = data.features[0],
    a = first.attributes;
  if (!point(first.centroid?.x, first.centroid?.y))
    throw Error('Invalid parcel centroid');

  if (
    data.features.length !== 1 ||
    a.county !== 'Utah County' ||
    a.clean_id !== id.replace(/^0+/, '') ||
    a.year !== 2024
  )
    throw invalidSourceRecord;
  const site = siteOf({ street: a.situs_add1, city: a.situs_city });
  // The State Auditor's 2024 map identifies ml1 as the 2023 market value.
  // https://www.arcgis.com/home/item.html?id=ccc0cd80162840ef9a39177ffd5cd2b1
  const values = [[a.year, a.market, null]];
  if (a.ml1 != null && !(a.ml1 === 0 && a.mc1 === 0 && a.mcp1 === 0)) {
    if (
      a.mc1 != null &&
      (!Number.isFinite(a.mc1) || Math.abs(a.market - a.ml1 - a.mc1) > 0.011)
    )
      throw Error('Conflicting year-over-year values');
    values.push([a.year - 1, a.ml1, null]);
  }
  const year = a.year_built,
    area = a.sq_feet,
    usage = a.prop_type,
    acres = a.acres,
    county = a.county;

  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  if (
    ['Residential', 'Industrial', 'Commercial', 'Agricultural'].includes(usage)
  )
    property.property_usage_type = usage;
  if (year != null && year !== 0) {
    if (!Number.isInteger(year) || year < 1800 || year > values[0][0])
      throw invalidSourceRecord;
    property.property_structure_built_year = year;
  }
  if (Number.isSafeInteger(area) && area >= 10)
    property.total_area = String(area);

  for (const [, market, land] of values)
    if (
      !Number.isFinite(market) ||
      market < 0 ||
      (land != null && (!Number.isFinite(land) || land < 0 || land > market))
    )
      throw Error('Missing or conflicting valuation');
  return { first, property, site, values, acres, county };
}

async function mapPreparedRecord(ctx) {
  const [c, ...extra] = ctx.input.captures.captures;
  const req = c?.request,
    q = req?.multiValueQueryString;
  const id = /'([1-9]\d{0,8})'$/.exec(q?.where?.[0])?.[1]?.padStart(9, '0') || '';
  const expected = query(id);
  if (
    extra.length ||
    !valid(id) ||
    c.name !== 'parcel' ||
    c.type !== 'json' ||
    c.path !== 'captures/parcel.json' ||
    req.method !== 'GET' ||
    req.url !== url ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) =>
        !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw invalidSourceRecord;
  const { first, property, site, values, acres, county } = unpack(
    JSON.parse(await ctx.readCapture(c.name)),
    id,
  );
  const source = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: [type, from, to].join('_') });
  async function entity(type, value, index = '') {
    const name = type + index;
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  await ctx.writeJson(source, req);
  const doc = ctx.input.capture_documents?.[c.name];
  if (!doc) throw Error('Missing embedded GIS document');
  await link('source_http_request_has_source_document', source, doc);
  await entity('property', property);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      longitude: first.centroid.x,
      latitude: first.centroid.y,
      lot: null,
      block: null,
      section: null,
      range: null,
      township: null,
    }),
  );
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0])
            .replaceAll("'", '%27')
            .replaceAll('*', '%2A'),
      )
      .join('&');
  await link(
    'property_has_file',
    'property',
    await entity('file', { name: title + ' ' + id, original_url }),
  );

  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: id }),
  );
  const rings = first.geometry?.rings;
  if (
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (r) =>
        !Array.isArray(r) ||
        r.length < 4 ||
        r.some((p) => !Array.isArray(p) || !point(...p)) ||
        r[0].join() !== r.at(-1).join() ||
        new Set(r.map((p) => p.join())).size < 3,
    )
  )
    throw invalidSourceRecord;
  // Multiple rings cannot be represented as one polygon without losing topology.
  if (rings.length === 1)
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', {
        polygon: rings[0].map(([longitude, latitude]) => ({
          longitude,
          latitude,
        })),
      }),
    );
  if (Number.isFinite(acres) && acres > 0)
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        ...{
          lot_type: null,
          lot_length_feet: null,
          lot_width_feet: null,
          lot_area_sqft: null,
          landscaping_features: null,
          view: null,
          fencing_type: null,
          fence_height: null,
          fence_length: null,
          driveway_material: null,
          driveway_condition: null,
          lot_condition_issues: null,
        },
        lot_size_acre: acres,
      }),
    );
  await entity('tax_jurisdiction', {
    jurisdiction_name: county,
    jurisdiction_type: 'County',
  });

  for (const [tax_year, market, land] of values) {
    const tax = await entity(
      'tax',
      {
        tax_year,
        property_market_value_amount: market,
        property_land_amount: land,
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      '_' + tax_year,
    );
    await link('property_has_tax', 'property', tax);
    await link('tax_has_tax_jurisdiction', tax, 'tax_jurisdiction');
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
