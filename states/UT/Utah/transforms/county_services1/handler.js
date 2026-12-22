// UGRC SGID, Utah County LIR 2026 via Esri, item 69477c1143924bc9990cdb930b033fb5.
// https://gis.utah.gov/documentation/policy/license/ (CC BY 4.0).
const url =
  'https://services1.arcgis.com/99lidPhWCzftIe9K/ArcGIS/rest/services/Parcels_Utah_LIR/FeatureServer/0/query';
const fields = [
  'OBJECTID', 'COUNTY_NAME', 'COUNTY_ID', 'PARCEL_ID', 'PARCEL_ADD', 'PARCEL_CITY',
  'PARCEL_ACRES', 'PROP_CLASS', 'HOUSE_CNT', 'SUBDIV_NAME', 'BLDG_SQFT', 'FLOORS_CNT',
  'BUILT_YR', 'EFFBUILT_YR', 'CURRENT_ASOF', 'TOTAL_MKT_VALUE', 'LAND_MKT_VALUE',
];
const valid = (id) => typeof id === 'string' && /^(?!000000000)\d{9}$/.test(id);
const query = (id) => ({
  where: ["PARCEL_ID='" + id + "'"],
  outFields: [fields.join(',')],
  resultRecordCount: ['4'],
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
    !data ||
    !Array.isArray(data.fields) ||
    data.fields.length !== fields.length ||
    !fields.every((k) => data.fields.some((field) => field?.name === k)) ||
    Object.keys(data.fieldAliases || {}).some((k) => !fields.includes(k)) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length ||
    data.features.length > 4 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw invalidSourceRecord;
  const first = data.features[0],
    a = first?.attributes;
  if (!a || !point(first.centroid?.x, first.centroid?.y))
    throw invalidSourceRecord;

  // A parcel may repeat for each polygon. All non-geometric attributes
  // must agree. Do not add the same valuation or acreage twice.
  const centers = new Set();
  const objectIds = new Set();
  for (const row of data.features) {
    const b = row?.attributes;
    if (
      !b ||
      Object.keys(b).length !== fields.length ||
      !fields.every((k) => Object.hasOwn(b, k)) ||
      !Number.isSafeInteger(b.OBJECTID) ||
      objectIds.has(b.OBJECTID) ||
      fields.some((k) => k !== 'OBJECTID' && b[k] !== a[k]) ||
      !point(row.centroid?.x, row.centroid?.y)
    )
      throw invalidSourceRecord;
    objectIds.add(b.OBJECTID);
    centers.add(JSON.stringify([row.centroid.x, row.centroid.y]));
  }
  if (
    a.COUNTY_NAME !== 'Utah County' ||
    a.COUNTY_ID !== '25' ||
    a.PARCEL_ID !== id
  )
    throw invalidSourceRecord;
  const site = siteOf({ street: a.PARCEL_ADD, city: a.PARCEL_CITY });
  // UGRC publishes year-end tax rolls. Pin the specific Utah 2026 release
  // listed at https://gis.utah.gov/products/sgid/cadastre/parcels/ .
  // An arbitrary CURRENT_ASOF is not sufficient to date a new assessment.
  if (a.CURRENT_ASOF !== 1790748000000)
    throw invalidSourceRecord;
  const values = a.TOTAL_MKT_VALUE == null && a.LAND_MKT_VALUE == null
    ? [] : [[2026, a.TOTAL_MKT_VALUE, a.LAND_MKT_VALUE]];
  const year = a.BUILT_YR,
    area = a.BLDG_SQFT,
    usage = a.PROP_CLASS,
    acres = a.PARCEL_ACRES,
    county = a.COUNTY_NAME;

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
    if (!Number.isInteger(year) || year < 1800 || year > 2026)
      throw invalidSourceRecord;
    property.property_structure_built_year = year;
  }
  if (Number.isSafeInteger(area) && area >= 10)
    property.total_area = String(area);

  if (a.EFFBUILT_YR != null && a.EFFBUILT_YR !== 0) {
    if (
      !Number.isInteger(a.EFFBUILT_YR) ||
      a.EFFBUILT_YR < 1800 ||
      a.EFFBUILT_YR > 2026
    )
      throw invalidSourceRecord;
    property.property_effective_built_year = a.EFFBUILT_YR;
  }
  if (/^[1-9]\d{0,5}$/.test(a.HOUSE_CNT))
    property.number_of_units = Number(a.HOUSE_CNT);
  if (typeof a.SUBDIV_NAME === 'string' && clean(a.SUBDIV_NAME) && !invalid.test(clean(a.SUBDIV_NAME)))
    property.subdivision = a.SUBDIV_NAME.trim();

  for (const [, market, land] of values)
    if (
      !Number.isFinite(market) ||
      market < 0 ||
      (land != null && (!Number.isFinite(land) || land < 0 || land > market))
    )
      throw invalidSourceRecord;
  // A polygon centroid is not a parcel centroid for a split parcel.
  const center = centers.size === 1 ? first.centroid : null;
  return {
    features: data.features,
    center,
    property,
    site,
    values,
    acres,
    county,
  };
}

async function mapPreparedRecord(ctx) {
  const [c, ...extra] = ctx.input.captures.captures;
  const req = c?.request,
    q = req?.multiValueQueryString;
  const id = /'(\d{9})'$/.exec(q?.where?.[0])?.[1];
  const expected = query(id);
  if (
    extra.length ||
    (ctx.input.captures.request_identifier != null &&
      ctx.input.captures.request_identifier !== id) ||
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
  const raw = await ctx.readCapture(c.name);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw invalidSourceRecord;
  }
  const { features, center, property, site, values, acres, county } = unpack(data, id);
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
  if (!doc) throw invalidSourceRecord;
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
      longitude: center?.x ?? null,
      latitude: center?.y ?? null,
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
    await entity('file', { name: 'UGRC SGID Utah County LIR 2026 via Esri, selected, deduplicated and normalized under https://creativecommons.org/licenses/by/4.0/', original_url }),
  );

  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: id }),
  );
  const polygons = new Set();
  for (const feature of features) {
    const rings = feature.geometry?.rings;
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
    if (rings.length === 1 && !polygons.has(JSON.stringify(rings))) {
      polygons.add(JSON.stringify(rings));
      await link(
        'parcel_has_geometry',
        'parcel',
        await entity(
          'geometry',
          {
            polygon: rings[0].map(([longitude, latitude]) => ({
              longitude,
              latitude,
            })),
          },
          '_' + polygons.size,
        ),
      );
    }
  }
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
  if (values.length) await entity('tax_jurisdiction', {
    jurisdiction_name: county,
    jurisdiction_type: 'County',
  });

  const floors = features[0].attributes.FLOORS_CNT;
  if (Number.isFinite(floors) && floors > 0)
    await link(
      'property_has_structure',
      'property',
      await entity('structure', {
        ...{
          architectural_style_type: null,
          attachment_type: null,
          exterior_wall_material_primary: null,
          exterior_wall_material_secondary: null,
          exterior_wall_condition: null,
          exterior_wall_insulation_type: null,
          flooring_material_primary: null,
          flooring_material_secondary: null,
          subfloor_material: null,
          flooring_condition: null,
          interior_wall_structure_material: null,
          interior_wall_surface_material_primary: null,
          interior_wall_surface_material_secondary: null,
          interior_wall_finish_primary: null,
          interior_wall_finish_secondary: null,
          interior_wall_condition: null,
          roof_covering_material: null,
          roof_underlayment_type: null,
          roof_structure_material: null,
          roof_design_type: null,
          roof_condition: null,
          roof_age_years: null,
          gutters_material: null,
          gutters_condition: null,
          roof_material_type: null,
          foundation_type: null,
          foundation_material: null,
          foundation_waterproofing: null,
          foundation_condition: null,
          ceiling_structure_material: null,
          ceiling_surface_material: null,
          ceiling_insulation_type: null,
          ceiling_height_average: null,
          ceiling_condition: null,
          exterior_door_material: null,
          interior_door_material: null,
          window_frame_material: null,
          window_glazing_type: null,
          window_operation_type: null,
          window_screen_material: null,
          primary_framing_material: null,
          secondary_framing_material: null,
          structural_damage_indicators: null,
        },
        number_of_stories: floors,
      }),
    );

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
