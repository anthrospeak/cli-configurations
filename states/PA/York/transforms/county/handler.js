// York County Assessment and YCPC open data. Illustration and demonstration only.
const validPin = (id) => typeof id === 'string' && /^[0-9]{2}[A-Z0-9]{11}$/.test(id);
const capture = 'parcels';
const url = 'https://arcweb1.ycpc.org/server/rest/services/OPEN_DATA/Parcels/FeatureServer/0/query';
const fields = [
  'PIDN', 'DISTRICT', 'BLOCK', 'MAP', 'PARCEL', 'PARCEL_MAJOR', 'PARCEL_MINOR',
  'SITE_ST_NO', 'SITE_ST_DIR', 'SITE_ST_NAME', 'SITE_ST_SUF', 'PROPADR',
  'CLASS', 'LUC', 'ACRES', 'STYLE', 'NUM_STORIE', 'YRBLT', 'RES_LIVING_AREA',
  'COMM_YEAR_BUILT', 'HEATSYS', 'FUEL', 'CLEAN_GREEN', 'APRLAND', 'APRBLDG',
  'APRTOTAL', 'SALEDT', 'DEED_BK', 'DEED_PG',
];
const query = (id) => ({
  where: ["PIDN='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error && !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.features) && data.features.length === 1 &&
    a?.PIDN === id && a.DISTRICT === id.slice(0, 2) && a.BLOCK === id.slice(2, 5) &&
    a.MAP === id.slice(5, 7) && a.PARCEL === id.slice(7) &&
    a.PARCEL_MAJOR === id.slice(7, 11) && a.PARCEL_MINOR === id.slice(11) &&
    Object.keys(a).length === fields.length && fields.every((k) => Object.hasOwn(a, k))
  );
}
const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/;
const suffixes =
  'St Rd Ave Ln Dr Ct Cir Ter Blvd Way Pl Hwy Trl Pkwy Sq Loop Run Xing Row Hts Plz Pt Aly Cv Pike Rdg Grv Mnr Park Walk Lk Trce Path Ext Byp Crk'.split(
    ' ',
  );
function suffix(value) {
  const full = {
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
  return suffixes.find((s) => s.toUpperCase() === (full[value] || value));
}
const text = (v) => typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, ' ') : '';
function situs(a) {
  const no = a.SITE_ST_NO;
  const dir = text(a.SITE_ST_DIR);
  const street = text(a.SITE_ST_NAME);
  const end = text(a.SITE_ST_SUF);
  const type = suffix(end);
  const line = text(a.PROPADR);
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  const base = unit ? line.slice(0, unit.index) : line;
  if (!Number.isSafeInteger(no) || no <= 0 || no >= 99999 ||
      (a.SITE_ST_DIR != null && typeof a.SITE_ST_DIR !== 'string') ||
      (dir && !direction.test(dir)) || !type ||
      !/^(?:[A-Z][A-Z '-]*|\d+(?:ST|ND|RD|TH))$/.test(street) ||
      /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|TBD|VACANT|BOX|APT|SUITE|STE|UNIT|BLDG|AND|OR|VARIOUS|MULTIPLE|NO NAME|NO STREET|NOT ASSIGNED|NA)\b/.test(street) ||
      (unit && /^(?:0+|NONE|TBD|UNK|UNKNOWN|NULL|NA)$/.test(unit[1])) ||
      base !== [no, dir, street, end].filter(Boolean).join(' ')) return null;
  return {
    street_number: String(no),
    street_name: street,
    street_suffix_type: type,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    county_name: 'York',
    state_code: 'PA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  };
}
export async function handler(ctx) {
  const list = ctx.input?.captures?.captures;
  if (!Array.isArray(list) || list.length !== 1 || list[0]?.name !== capture)
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.[capture]) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const request = list[0].request;
  const q = request?.multiValueQueryString;
  const id = requestPin(q);
  if (
    !validPin(id) ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url'
  )
    return ctx.reject('INVALID_REQUEST');
  const archiveId = ctx.input.captures.request_identifier;
  if (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
    return ctx.reject('CONFLICTING_REQUEST_ID');
  if (archiveId != null && archiveId !== id) return ctx.reject('CONFLICTING_REQUEST_ID');
  const expected = query(id);
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    return ctx.reject('INVALID_QUERY');
  const raw = await ctx.readCapture(capture);
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_JSON');
    throw error;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('SOURCE_TEMPORARY');
  if (!validResponse(data, id)) return ctx.reject('INVALID_PARCEL_RESPONSE');
  return transform(ctx, request, id, data);
}
const requestPin = (q) => /^PIDN='([^']+)'$/.exec(q?.where?.[0])?.[1];
async function transform(ctx, request, id, data) {
  const { attributes: a, geometry } = data.features[0];
  const { x, y } = data.features[0].centroid ?? {};
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -77.15 || x > -76.22 || y < 39.71 || y > 40.23)
    return ctx.reject('INVALID_CENTROID');
  const site = situs(a);
  if (!site) return ctx.reject('INVALID_SITUS');
  const years = [a.YRBLT, a.COMM_YEAR_BUILT].filter((v) => v != null && v !== 0);
  if (years.some((v) => !Number.isInteger(v) || v < 1600 || v > new Date().getUTCFullYear()))
    return ctx.reject('INVALID_BUILD_YEAR');
  // Mixed sites may have multiple structures with different years.
  const year = new Set(years).size === 1 ? years[0] : null;
  const living = a.RES_LIVING_AREA;
  if (living != null && living !== 0 && (!Number.isSafeInteger(living) || living < 10))
    return ctx.reject('INVALID_LIVING_AREA');
  const acres = a.ACRES;
  if (acres !== null && (!Number.isFinite(acres) || acres < 0))
    return ctx.reject('INVALID_LOT_AREA');
  const rings = geometry?.rings;
  if (!Array.isArray(rings) || !rings.length) return ctx.reject('MISSING_BOUNDARY');
  let holes = 0;
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !Number.isFinite(p[0]) ||
          !Number.isFinite(p[1]) ||
          p[0] < -77.15 ||
          p[0] > -76.22 ||
          p[1] < 39.71 ||
          p[1] > 40.23,
      ) ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
      new Set(ring.map((p) => p.join())).size < 3
    )
      return ctx.reject('INVALID_BOUNDARY');
    // ArcGIS exterior rings run clockwise. Translate before summing to limit cancellation.
    const [x, y] = ring[0];
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i - 1][0] - x) * (ring[i][1] - y) - (ring[i][0] - x) * (ring[i - 1][1] - y);
    if (!area) return ctx.reject('DEGENERATE_BOUNDARY');
    if (area > 0) holes++;
  }
  if (holes === rings.length) return ctx.reject('INVALID_BOUNDARY');
  if (a.NUM_STORIE != null && (!Number.isFinite(a.NUM_STORIE) || a.NUM_STORIE < 0))
    return ctx.reject('INVALID_STORIES');
  if ([a.DEED_BK, a.DEED_PG].some((v) => v != null && v !== '' &&
      (typeof v !== 'string' || !/^[A-Za-z0-9-]+$/.test(v))))
    return ctx.reject('INVALID_DEED_REFERENCE');
  // SALEDT is text. Reject rollover dates and placeholders.
  let date = null;
  if (a.SALEDT != null && a.SALEDT !== '') {
    const m = typeof a.SALEDT === 'string' && /^(\d{2})-([A-Z]{3})-(\d{4})$/.exec(a.SALEDT);
    const month = m && 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(m[2]);
    if (!m || month < 0 || Number(m[3]) < 1749) return ctx.reject('INVALID_TRANSFER_DATE');
    const stamp = Date.UTC(Number(m[3]), month, Number(m[1]));
    date = new Date(stamp).toISOString().slice(0, 10);
    if (stamp > Date.now() || date.slice(8) !== m[1] ||
        ['1899-12-30', '1900-01-01'].includes(date)) return ctx.reject('INVALID_TRANSFER_DATE');
  }
  const trace = (key, entity, field) =>
    ctx.map(capture, ['features', 0, 'attributes', key], { entity, field });
  const source = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to });
  async function entity(type, value, index = '') {
    const name = type + index;
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  ctx.map(capture, ['features', 0, 'centroid', 'x'], { entity: 'location', field: 'longitude' });
  ctx.map(capture, ['features', 0, 'centroid', 'y'], { entity: 'location', field: 'latitude' });
  trace('PIDN', 'property', 'parcel_identifier');
  trace('SITE_ST_NO', 'normalized_address', 'street_number');
  trace('SITE_ST_NAME', 'normalized_address', 'street_name');
  trace('SITE_ST_SUF', 'normalized_address', 'street_suffix_type');
  if (site.street_pre_directional_text) trace('SITE_ST_DIR', 'normalized_address', 'street_pre_directional_text');
  if (site.unit_identifier) trace('PROPADR', 'normalized_address', 'unit_identifier');
  await ctx.writeJson(source, request);
  await link('source_http_request_has_source_document', source, ctx.input.capture_documents[capture]);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  trace('PIDN', 'property', 'property_type');
  if (year) {
    property.property_structure_built_year = year;
    for (const key of ['YRBLT', 'COMM_YEAR_BUILT'])
      if (a[key] === year) trace(key, 'property', 'property_structure_built_year');
  }
  if (living) {
    property.livable_floor_area = String(living);
    trace('RES_LIVING_AREA', 'property', 'livable_floor_area');
  }
  const usage = { R: 'Residential', A: 'Residential', C: 'Commercial', I: 'Industrial', F: 'Agricultural' };
  if (Object.hasOwn(usage, a.CLASS)) {
    property.property_usage_type = usage[a.CLASS];
    trace('CLASS', 'property', 'property_usage_type');
  }
  if (a.CLASS === 'R' && (a.STYLE === 'RW' || a.LUC === '108')) {
    property.structure_form = 'TownhouseRowhouse';
    trace(a.STYLE === 'RW' ? 'STYLE' : 'LUC', 'property', 'structure_form');
  }
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      longitude: x, latitude: y, section: null, range: null, township: null, block: null, lot: null,
    }),
  );
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'York County Assessment and YCPC Parcels',
      original_url: 'https://www.arcgis.com/home/item.html?id=803b4da39e7b457ab6e7a5eeb3410abb',
    }),
  );
  trace('PIDN', 'parcel', 'parcel_identifier');
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }));
  // One geometry per disjoint exterior. Keep polygons with holes in the
  // original evidence only, as the schema cannot encode a cutout.
  if (!holes)
    for (const [i, ring] of rings.entries()) {
      ctx.map(capture, ['features', 0, 'geometry', 'rings', i], {
        entity: 'geometry_' + i,
        field: 'polygon',
      });
      const polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }));
      await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }, '_' + i));
    }
  if (acres > 0) {
    trace('ACRES', 'lot', 'lot_size_acre');
    trace('ACRES', 'lot', 'lot_type');
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_area_sqft: null,
        lot_size_acre: acres,
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
      }),
    );
  }
  const style = { RC: 'Ranch', CO: 'Colonial' };
  const architecture = Object.hasOwn(style, a.STYLE) ? style[a.STYLE] : null;
  const attachment = a.STYLE === 'HD' ? 'SemiDetached' : null;
  if (a.NUM_STORIE > 0 || architecture || attachment) {
    const structure = {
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
    };
    if (a.NUM_STORIE > 0) {
      structure.number_of_stories = a.NUM_STORIE;
      trace('NUM_STORIE', 'structure', 'number_of_stories');
    }
    if (architecture) {
      structure.architectural_style_type = architecture;
      trace('STYLE', 'structure', 'architectural_style_type');
    }
    if (attachment) {
      structure.attachment_type = attachment;
      trace('STYLE', 'structure', 'attachment_type');
    }
    await link('property_has_structure', 'property', await entity('structure', structure));
  }
  // Neither warm air nor hot water alone establishes an equipment type.
  // The source's generic gas code does not distinguish propane from natural gas.
  const systems = new Map([[3, 'Electric'], [5, 'HeatPump'], [6, 'Solar']]);
  const fuels = new Map([[3, 'Electric'], [4, 'Oil'], [6, 'Solar']]);
  if (systems.has(a.HEATSYS) || fuels.has(a.FUEL)) {
    const utility = {
      cooling_system_type: null,
      heating_system_type: null,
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
    };
    if (systems.has(a.HEATSYS)) {
      utility.heating_system_type = systems.get(a.HEATSYS);
      trace('HEATSYS', 'utility', 'heating_system_type');
    }
    if (fuels.has(a.FUEL)) {
      utility.heating_fuel_type = fuels.get(a.FUEL);
      trace('FUEL', 'utility', 'heating_fuel_type');
    }
    await link('property_has_utility', 'property', await entity('utility', utility));
  }
  if (!date) return;
  // The parcel layer does not establish parcel-level price allocation.
  trace('SALEDT', 'sales_history', 'ownership_transfer_date');
  await entity('sales_history', { ownership_transfer_date: date });
  await link('property_has_sales_history', 'property', 'sales_history');
  if (a.DEED_BK && a.DEED_PG && !/^0+$/.test(a.DEED_BK) && !/^0+$/.test(a.DEED_PG)) {
    trace('DEED_BK', 'deed', 'book');
    trace('DEED_PG', 'deed', 'page');
    await entity('deed', { book: a.DEED_BK, page: a.DEED_PG });
    await link('sales_history_has_deed', 'sales_history', 'deed');
    await link('deed_has_file', 'deed', 'file');
  }
}
