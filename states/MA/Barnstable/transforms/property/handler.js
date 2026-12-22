// Bureau of Geographic Information (MassGIS), Commonwealth of Massachusetts,
// Executive Office of Technology and Security Services. Parcel maps are approximate.
const url =
  'https://services1.arcgis.com/hGdibHYSPO59RG1h/ArcGIS/rest/services/Massachusetts_Property_Tax_Parcels/FeatureServer/0/query';
const towns = {
  20: 'BARNSTABLE',
  36: 'BOURNE',
  41: 'BREWSTER',
  55: 'CHATHAM',
  75: 'DENNIS',
  86: 'EASTHAM',
  96: 'FALMOUTH',
  126: 'HARWICH',
  172: 'MASHPEE',
  224: 'ORLEANS',
  242: 'PROVINCETOWN',
  261: 'SANDWICH',
  300: 'TRURO',
  318: 'WELLFLEET',
  351: 'YARMOUTH',
};
const fields = [
  'LOC_ID',
  'PROP_ID',
  'TOWN_ID',
  'POLY_TYPE',
  'SITE_ADDR',
  'ADDR_NUM',
  'FULL_STR',
  'LOCATION',
  'CITY',
  'ZIP',
  'USE_CODE',
  'YEAR_BUILT',
  'UNITS',
  'ZONING',
  'STYLE',
  'STORIES',
  'LOT_SIZE',
  'LOT_UNITS',
  'FY',
  'BLDG_VAL',
  'LAND_VAL',
  'TOTAL_VAL',
  'LS_DATE',
  'LS_BOOK',
  'LS_PAGE',
];
function query(id) {
  if (typeof id !== 'string' || !/^(?:F_\d{6,7}_\d{7}|M_\d{6}_\d{6})$/.test(id)) return null;
  // Use the State Plane coordinates already encoded in LOC_ID to bound the
  // spatial index scan. Only exact, unique LOC_ID matches are admissible.
  const [unit, east, north] = id.split('_');
  const x = Number(east),
    y = Number(north);
  return {
    where: ["LOC_ID='" + id + "' AND TOWN_ID IN (" + Object.keys(towns).join(',') + ')'],
    geometry: [[x - 100, y - 100, x + 100, y + 100].join(',')],
    geometryType: ['esriGeometryEnvelope'],
    inSR: [unit === 'F' ? '2249' : '26986'],
    outFields: [fields.join(',')],
    returnGeometry: ['true'],
    outSR: ['4326'],
    resultRecordCount: ['2'],
    f: ['json'],
  };
}
const clean = (v) => (typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, ' ') : '');
const bad =
  /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|NONE|NULL|NA|N A|UNK|VACANT|TBD|NOT PROVIDED|NOT AVAILABLE|NO NAME|NO STREET|MULTIPLE|VARIOUS|PO BOX|REDACTED|PENDING|UNDEFINED)\b/;
const suffixes = {
  AVENUE: 'Ave',
  AV: 'Ave',
  STREET: 'St',
  ROAD: 'Rd',
  LANE: 'Ln',
  DRIVE: 'Dr',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  TERRACE: 'Ter',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  PARKWAY: 'Pkwy',
  HIGHWAY: 'Hwy',
  SQUARE: 'Sq',
  COVE: 'Cv',
  EXTENSION: 'Ext',
  LANDING: 'Lndg',
  POINT: 'Pt',
  HILL: 'Hl',
};
for (const type of 'Ave St Rd Ln Dr Cir Ct Blvd Ter Pl Trl Pkwy Hwy Sq Cv Ext Lndg Pt Hl Path Way Walk Loop Park Run Pike'.split(
  ' ',
))
  suffixes[type.toUpperCase()] = type;

function address(a) {
  const number = clean(a.ADDR_NUM),
    street = clean(a.FULL_STR),
    city = clean(a.CITY);
  const [site, locality, ...extra] = clean(a.SITE_ADDR).split(/,\s*/);
  const base = number + ' ' + street;
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !street ||
    bad.test(site) ||
    !(site === base || site.startsWith(base + ' ')) ||
    city !== towns[a.TOWN_ID] ||
    extra.length
  )
    return null;
  // Barnstable's SITE_ADDR often ends in a village. Keep the reported CITY.
  if (
    locality !== undefined &&
    locality !== city &&
    !(
      a.TOWN_ID === 20 &&
      /^(?:HYANNIS|CENTERVILLE|COTUIT|MARSTONS MILLS|OSTERVILLE|WEST BARNSTABLE)$/.test(locality)
    )
  )
    return null;
  const zip = clean(a.ZIP);
  if (
    a.ZIP != null &&
    (typeof a.ZIP !== 'string' || (zip && !/^02[56]\d{2}(?:-?\d{4})?$/.test(zip)))
  )
    return null;
  const embedded = site.slice(base.length).trim();
  const secondary = clean(a.LOCATION);
  if (a.LOCATION != null && typeof a.LOCATION !== 'string') return null;
  const units = [];
  for (const text of [embedded, secondary].filter(Boolean)) {
    const m = /^(?:(?:UNIT|APT|SUITE|STE)\s+#?|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(text);
    const unit =
      m?.[1] || (text === secondary && /^(?:[A-Z]|[A-Z]?\d+[A-Z]?)$/.test(text) ? text : null);
    if (!unit || bad.test(unit) || /^(?:0+|REAR|SIDE|UNIT|APT|STE|SUITE)$/.test(unit)) return null;
    units.push(unit);
  }
  if (new Set(units).size > 1 || (clean(a.USE_CODE).startsWith('102') && !units.length))
    return null;
  const tokens = street.replace(/\./g, '').split(' ');
  const direction = /^(?:N|S|E|W|NW|NE|SW|SE)$/;
  const post = tokens.length > 2 && direction.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffix = tokens.length > 1 ? suffixes[tokens.at(-1)] : null;
  if (suffix) tokens.pop();
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null;
  const name = tokens.join(' ');
  if (
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    (!suffix && tokens.length > 1) ||
    /\b(?:APT|UNIT|BLDG|REAR|SUITE|STE|FLOOR|LOT|BOX)\b| \d+$/.test(name)
  )
    return null;
  return {
    country_code: 'US',
    state_code: 'MA',
    county_name: 'Barnstable',
    city_name: city,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(5).replace('-', '') || null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: units[0] || null,
    route_number: null,
  };
}

function propertyOf(a) {
  const code = clean(a.USE_CODE).slice(0, 3);
  if (!/^\d{3}$/.test(code)) return null;
  // LOC_ID is the statewide parcel key. PROP_ID is local to a municipality.
  const p = { parcel_identifier: a.LOC_ID, property_legal_description_text: null };
  if (code === '102') {
    p.property_type = 'Unit';
    p.ownership_estate_type = 'Condominium';
  } else if (/^(?:13[012]|39[012]|49[012])$/.test(code) && !(a.YEAR_BUILT > 0 || a.BLDG_VAL > 0))
    p.property_type = 'LandParcel';
  else if (a.YEAR_BUILT > 0 || a.BLDG_VAL > 0) p.property_type = 'Building';
  else return null;
  const usage = { 1: 'Residential', 3: 'Commercial', 4: 'Industrial' }[code[0]];
  if (usage) p.property_usage_type = usage;
  if (code === '104') p.structure_form = 'Duplex';
  if (code === '105') p.structure_form = 'Triplex';
  if (Number.isSafeInteger(a.YEAR_BUILT) && a.YEAR_BUILT >= 1600 && a.YEAR_BUILT <= a.FY)
    p.property_structure_built_year = a.YEAR_BUILT;
  if (Number.isSafeInteger(a.UNITS) && a.UNITS > 0) p.number_of_units = a.UNITS;
  if (clean(a.ZONING) && !bad.test(clean(a.ZONING))) p.zoning = a.ZONING;
  return p;
}
export async function handler(ctx) {
  const { input, reject, retry, block, skip, writeJson, writeRelationship } = ctx;
  const caps = input?.captures?.captures;
  if (!Array.isArray(caps) || caps.length !== 1 || caps[0]?.name !== 'parcel')
    return reject('INVALID_CAPTURE_LIST');
  if (!input.capture_documents?.parcel) return block('EMBED_CAPTURES_REQUIRED');
  const request = caps[0].request,
    q = request?.multiValueQueryString;
  const id = /^LOC_ID='([^']+)' AND /.exec(q?.where?.[0])?.[1];
  const expected = query(id);
  if (
    !expected ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).some((k) => !['url', 'method', 'multiValueQueryString'].includes(k)) ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    return reject('INVALID_CAPTURE_REQUEST');
  if (
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    return reject('CONFLICTING_SELECTOR');
  const bytes = ctx.readCaptureBytes('parcel');
  let data;
  try {
    data = JSON.parse(bytes.toString());
  } catch (e) {
    if (e instanceof SyntaxError) return reject('MALFORMED_JSON');
    throw e;
  }
  if ([429, 500, 502, 503, 504].includes(data?.error?.code))
    return retry('MASSGIS_TEMPORARILY_UNAVAILABLE');
  if (
    data?.error ||
    !Array.isArray(data?.features) ||
    data.exceededTransferLimit ||
    data.features.length !== 1
  )
    return reject('MISSING_OR_AMBIGUOUS_PARCEL');
  const feature = data.features[0],
    a = feature?.attributes;
  if (
    a?.LOC_ID !== id ||
    !Number.isInteger(a.TOWN_ID) ||
    !Object.hasOwn(towns, a.TOWN_ID) ||
    !['FEE', 'TAX'].includes(a.POLY_TYPE) ||
    !clean(a.PROP_ID) ||
    bad.test(clean(a.PROP_ID)) ||
    Object.keys(a).some((k) => !fields.includes(k)) ||
    fields.some((k) => !Object.hasOwn(a, k))
  )
    return reject('INVALID_PARCEL_EVIDENCE');
  const site = address(a);
  if (!site) return reject('INVALID_OR_CONFLICTING_SITUS');
  if (!Number.isSafeInteger(a.FY) || a.FY < 1900 || a.FY > 2100)
    return reject('INVALID_ASSESSMENT_YEAR');
  const property = propertyOf(a);
  if (!property) return reject('UNSUPPORTED_PROPERTY_TYPE');
  const d = a.LS_DATE;
  let sale;
  if (
    typeof d === 'string' &&
    /^(?:18|19|20)\d{6}$/.test(d) &&
    Number(d.slice(0, 4)) <= a.FY &&
    !['18991230', '18991231', '19000101', '19700101'].includes(d)
  ) {
    const iso = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6);
    const date = new Date(iso);
    // The layer does not establish parcel-level allocation of consideration.
    if (Number.isFinite(+date) && date.toISOString().slice(0, 10) === iso)
      sale = { ownership_transfer_date: iso };
  }
  const values = [a.TOTAL_VAL, a.BLDG_VAL, a.LAND_VAL];
  if (
    values.every((v) => v == null) ||
    values.some((v) => v != null && (!Number.isSafeInteger(v) || v < 0))
  )
    return reject('INVALID_ASSESSMENT_VALUES');
  // TOTAL_VAL may include improvements outside the building and land amounts.
  const tax = {
    tax_year: a.FY,
    property_assessed_value_amount: a.TOTAL_VAL,
    property_building_amount: a.BLDG_VAL,
    property_land_amount: a.LAND_VAL,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  const rings = feature.geometry?.rings;
  if (data.spatialReference?.wkid !== 4326 || !Array.isArray(rings) || !rings.length)
    return reject('INVALID_PARCEL_GEOMETRY');
  // Lexicon has one polygon without holes. Never flatten multipart boundaries.
  let polygon;
  if (rings.length === 1) {
    const ring = rings[0];
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -70.9 ||
          p[0] > -69.8 ||
          p[1] < 41.4 ||
          p[1] > 42.2,
      ) ||
      ring[0].join() !== ring.at(-1).join() ||
      new Set(ring.map((p) => p.join())).size < 3
    )
      return reject('INVALID_RING');
    const [x, y] = ring[0];
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i - 1][0] - x) * (ring[i][1] - y) - (ring[i][0] - x) * (ring[i - 1][1] - y);
    if (area >= 0) return reject('INVALID_EXTERIOR_RING');
    polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }));
  }
  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  trace('LOC_ID', 'property', 'parcel_identifier');
  for (const [key, field] of Object.entries({
    YEAR_BUILT: 'property_structure_built_year',
    UNITS: 'number_of_units',
    ZONING: 'zoning',
    USE_CODE: 'property_type',
  }))
    if (property[field] != null) trace(key, 'property', field);
  for (const [key, field] of Object.entries({
    CITY: 'city_name',
    ZIP: 'postal_code',
    ADDR_NUM: 'street_number',
    FULL_STR: 'street_name',
    TOWN_ID: 'county_name',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  if (site.unit_identifier)
    trace(clean(a.LOCATION) ? 'LOCATION' : 'SITE_ADDR', 'normalized_address', 'unit_identifier');
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  async function emit(type, value, from = 'property', relation = from + '_has_' + type) {
    await writeJson(type, value);
    await link(type + '_has_source_http_request', type, 'source_http_request');
    if (type !== 'property') await link(relation, from, type);
  }
  await writeJson('source_http_request', request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  );
  await emit('property', property);
  await emit('normalized_address', site, 'property', 'property_has_address');
  // Required PLSS fields have no equivalents in this layer.
  await emit('location', { township: null, range: null, section: null, block: null });
  const qs = Object.entries(expected)
    .map(
      ([k, [v]]) =>
        k +
        '=' +
        encodeURIComponent(v).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29'),
    )
    .join('&');
  await emit('file', {
    name: 'MassGIS assessment ' + a.PROP_ID + '.json',
    original_url: url + '?' + qs,
  });
  trace('LOC_ID', 'parcel', 'parcel_identifier');
  await emit('parcel', { parcel_identifier: id });
  if (polygon) {
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], {
      entity: 'geometry',
      field: 'polygon',
    });
    await emit('geometry', { polygon }, 'parcel');
  }
  const empty = (keys) => Object.fromEntries(keys.split(' ').map((k) => [k, null]));
  const lotUnit = clean(a.LOT_UNITS);
  if (
    Number.isFinite(a.LOT_SIZE) &&
    a.LOT_SIZE > 0 &&
    ['ACRES', 'A', 'S', 'SQ FT', 'SQUARE FEET'].includes(lotUnit)
  ) {
    const lot = empty(
      'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
    );
    if (lotUnit === 'ACRES' || lotUnit === 'A') lot.lot_size_acre = a.LOT_SIZE;
    else if (Number.isSafeInteger(a.LOT_SIZE)) lot.lot_area_sqft = a.LOT_SIZE;
    else lot.lot_size_acre = a.LOT_SIZE / 43560;
    trace('LOT_SIZE', 'lot', lot.lot_size_acre ? 'lot_size_acre' : 'lot_area_sqft');
    await emit('lot', lot);
  }
  const style = [
    'Contemporary',
    'Victorian',
    'Ranch',
    'Craftsman',
    'Tudor',
    'Colonial',
    'Farmhouse',
  ].find((s) => s.toUpperCase() === clean(a.STYLE));
  const stories = /^\d+(?:\.\d+)?$/.test(clean(a.STORIES)) ? Number(a.STORIES) : null;
  if (style || stories > 0) {
    const structure = empty(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    );
    if (style) {
      structure.architectural_style_type = style;
      trace('STYLE', 'structure', 'architectural_style_type');
    }
    if (stories > 0) {
      structure.number_of_stories = stories;
      trace('STORIES', 'structure', 'number_of_stories');
    }
    await emit('structure', structure);
  }

  for (const [key, field] of Object.entries({
    FY: 'tax_year',
    TOTAL_VAL: 'property_assessed_value_amount',
    BLDG_VAL: 'property_building_amount',
    LAND_VAL: 'property_land_amount',
  }))
    if (tax[field] != null) trace(key, 'tax', field);
  await emit('tax', tax);

  if (sale) {
    trace('LS_DATE', 'sales_history', 'ownership_transfer_date');
    await emit('sales_history', sale);

    const reference = (v) => typeof v === 'string' && /^\d+$/.test(v) && !/^0+$/.test(v);
    if (reference(a.LS_BOOK) && reference(a.LS_PAGE)) {
      trace('LS_BOOK', 'deed', 'book');
      trace('LS_PAGE', 'deed', 'page');
      await emit('deed', { book: a.LS_BOOK, page: a.LS_PAGE }, 'sales_history');
    }
  }
}
