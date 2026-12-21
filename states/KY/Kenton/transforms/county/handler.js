const url = 'https://kcgis.kentoncountyky.gov:6443/arcgis/rest/services/PVAWebMap2/MapServer/15/query';
const fields = [
  'PIDN,ADDRESS,STREET_NUM,STREET,STREET_SUFFIX,CITY_TEXT,PARCEL_ZIP',
  'LANDUSE_TEXT,CLASS_TEXT,LEGAL1,LEGAL2,LEGAL3,LEGAL4,Sub_Text,SUB_LOT,GIS_SQFT,GIS_ACRE',
  'YR_BUILT,LV_SQFT,BLDG_SQFT,Structure,Foundation,BasementType,BasementFinish,HeatType,HeatSource,Cooling',
  'TAX_YEAR,LANDVALUE,BLDGVALUE,TOTALASSES,EXMPT_AMT,TAXABLEVAL',
  'RECD_DATE,Sale_Year,Sale_Month,Sale_Day,SALE_TEXT,DEED',
].join(',');
const valid = (id) => typeof id === 'string' && /^\d{3}-\d{2}-\d{2}-\d{3}\.\d{2}$/.test(id);
const query = (id) => ({
  where: ["PIDN='" + id + "'"],
  outFields: [fields],
  resultRecordCount: ['2'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});

const condition = /^PIDN='(\d{3}-\d{2}-\d{2}-\d{3}\.\d{2})'$/;
const expectedQuery = query;
const captureName = 'parcel';
const parse = JSON.parse;
const clean = (s) => (typeof s === 'string' ? s.trim().toUpperCase().replace(/\s+/g, ' ') : '');
function siteAddress(raw, city, zip) {
  const line = clean(raw);
  const invalid =
    /\b(?:UNKNOWN|UNASSIGNED|NONE|MISSING|NULL|VACANT|VARIOUS|TBD|TBA|REDACTED|NOT AVAILABLE|NO ADDRESS|PO BOX|UNNAMED|UNAVAILABLE|UNDETERMINED|MULTIPLE|NOT ASSIGNED|UNDEFINED|TEST)\b/;
  if (typeof raw !== 'string' || /[\r\n]/.test(raw.trim()) || invalid.test(line) || invalid.test(city))
    return null;
  const unit = /[, ]+ *(?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  if (unit && /^0+$/.test(unit[1])) return null;
  const base = unit ? line.slice(0, unit.index) : line;
  const tokens = base.split(' ');
  const number = tokens.shift();
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const post = dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'Aly Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pike Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Trwy Ext Vis Vw Walk Way Xing'.split(
      ' ',
    );
  const suffix = suffixes.find((s) => s.toUpperCase() === tokens.at(-1));
  if (!suffix) return null;
  tokens.pop();
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const name = tokens.join(' ');
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|LOT|BLDG|TRLR|SPACE|BOX)\b/.test(name)
  )
    return null;
  const postal = /^(410\d\d)(?:-?(\d{4}))?$/.exec(zip);
  if (zip && !postal) return null;
  if (city && !/^[A-Z][A-Z '-]+$/.test(city)) return null;
  return {
    base,
    site: {
      street_number: number,
      street_name: name,
      street_suffix_type: suffix,
      street_pre_directional_text: pre,
      street_post_directional_text: post,
      route_number: null,
      unit_identifier: unit?.[1] ?? null,
      city_name: city || null,
      county_name: 'Kenton',
      state_code: 'KY',
      country_code: 'US',
      postal_code: postal?.[1] ?? null,
      plus_four_postal_code: postal?.[2] && postal[2] !== '0000' ? postal[2] : null,
    },
  };
}

export async function handler(ctx) {
  const manifest = ctx.input?.captures;
  const captures = manifest?.captures;
  if (!Array.isArray(captures) || captures.length !== 1 || captures[0]?.name !== captureName)
    return ctx.reject('EXPECTED_SINGLE_CAPTURE');
  const c = captures[0],
    request = c.request,
    q = request?.multiValueQueryString;
  const doc = ctx.input.capture_documents?.[captureName];
  if (!doc) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const where = q?.where?.[0];
  const id = typeof where === 'string' ? condition.exec(where)?.[1] : null;
  if (
    !id ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).some((k) => !['url', 'method', 'multiValueQueryString'].includes(k))
  )
    return ctx.reject('INVALID_SOURCE_REQUEST');
  const expected = expectedQuery(id);
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    )
  )
    return ctx.reject('QUERY_MISMATCH');
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
      .join('&');
  if (manifest.sourceUrl !== href.replaceAll('%20', '+')) return ctx.reject('SOURCE_URL_MISMATCH');
  if (manifest.request_identifier != null && manifest.request_identifier !== id)
    return ctx.reject('REQUEST_ID_MISMATCH');
  let data;
  const raw = await ctx.readCapture(captureName);
  try {
    data = parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_JSON');
    throw error;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('SERVICE_UNAVAILABLE');
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return ctx.reject('EXPECTED_ONE_COMPLETE_FEATURE');
  const feature = data.features[0],
    a = feature?.attributes;
  const keys = fields.split(',');
  if (
    !Array.isArray(data.fields) ||
    data.fields.length !== keys.length ||
    data.fields.some((field, i) => field?.name !== keys[i])
  )
    return ctx.reject('FIELD_METADATA_MISMATCH');
  if (
    !a ||
    Array.isArray(a) ||
    Object.keys(a).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(a, k))
  )
    return ctx.reject('INVALID_FEATURE_FIELDS');
  if (!valid(a.PIDN) || (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== a.PIDN))
    return ctx.reject('INVALID_PIDN');
  const trace = (k, entity, field) =>
    ctx.map(captureName, ['features', 0, 'attributes', k], { entity, field });
  function addressTrace(site) {
    for (const k of [
      'street_number',
      'street_name',
      'street_suffix_type',
      'street_pre_directional_text',
      'street_post_directional_text',
      'unit_identifier',
    ])
      if (site[k]) trace('ADDRESS', 'normalized_address', k);
  }
  const req = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to });
  async function entity(name, obj) {
    await ctx.writeJson(name, obj);
    await link(name + '_has_source_http_request', name, req);
    return name;
  }
  async function start() {
    await ctx.writeJson(req, request);
    await link('source_http_request_has_source_document', req, doc);
  }
  if (a.PIDN !== id) return ctx.reject('PIDN_MISMATCH');
  const textFields = [
    'CITY_TEXT',
    'PARCEL_ZIP',
    'STREET_NUM',
    'STREET',
    'STREET_SUFFIX',
    'LEGAL1',
    'LEGAL2',
    'LEGAL3',
    'LEGAL4',
    'Sub_Text',
    'SUB_LOT',
    'CLASS_TEXT',
    'LANDUSE_TEXT',
  ];
  if (textFields.some((k) => a[k] != null && typeof a[k] !== 'string'))
    return ctx.reject('INVALID_PARCEL_TEXT');
  const city = clean(a.CITY_TEXT);
  const address = siteAddress(
    a.ADDRESS,
    /^UNINCORPORATED( KENTON COUNTY)?$/.test(city) ? '' : city,
    clean(a.PARCEL_ZIP),
  );
  if (!address) return ctx.reject('INVALID_SITUS');
  const { base, site } = address;
  const components = [a.STREET_NUM, a.STREET, a.STREET_SUFFIX].map(clean).filter(Boolean).join(' ');
  if (components !== base) return ctx.reject('CONFLICTING_STREET');
  const use = clean(a.LANDUSE_TEXT);
  const types = {
    'SINGLE FAMILY': 'SingleFamily',
    CONDOMINIUM: 'Condominium',
    DUPLEX: 'Duplex',
    TOWNHOUSE: 'Townhouse',
    APARTMENT: 'Apartment',
    'MOBILE HOME': 'MobileHome',
    'VACANT LAND': 'VacantLand',
  };
  const propertyType = Object.hasOwn(types, use) ? types[use] : a.BLDG_SQFT > 0 ? 'Building' : null;
  if (!propertyType) return ctx.reject('UNSUPPORTED_PROPERTY_TYPE');
  const legal = ['LEGAL1', 'LEGAL2', 'LEGAL3', 'LEGAL4'].filter((k) => a[k]?.trim());
  const property = {
    parcel_identifier: id,
    property_type: propertyType,
    property_legal_description_text: legal.map((k) => a[k].trim()).join(' ') || null,
  };
  if (['Residential', 'Agricultural', 'Industrial', 'Commercial'].includes(a.CLASS_TEXT))
    property.property_usage_type = a.CLASS_TEXT;
  if (a.Sub_Text?.trim()) property.subdivision = a.Sub_Text.trim();
  if (a.YR_BUILT != null && a.YR_BUILT !== 0) {
    if (
      !Number.isInteger(a.YR_BUILT) ||
      a.YR_BUILT < 1600 ||
      a.YR_BUILT > new Date().getUTCFullYear() + 1
    )
      return ctx.reject('INVALID_YEAR_BUILT');
    property.property_structure_built_year = a.YR_BUILT;
  }
  for (const [k, field] of [
    ['LV_SQFT', 'livable_floor_area'],
    ['BLDG_SQFT', 'total_area'],
  ]) {
    if (a[k] == null || a[k] === 0) continue;
    if (!Number.isSafeInteger(a[k]) || a[k] < 10) return ctx.reject('INVALID_AREA');
    property[field] = String(a[k]);
  }
  if (a.BLDG_SQFT > 0 && a.LV_SQFT > a.BLDG_SQFT) return ctx.reject('CONFLICTING_AREA');
  const lotNumber = a.SUB_LOT?.trim();
  trace('PIDN', 'property', 'parcel_identifier');
  if (Object.hasOwn(types, use)) trace('LANDUSE_TEXT', 'property', 'property_type');
  else if (a.BLDG_SQFT > 0) trace('BLDG_SQFT', 'property', 'property_type');
  for (const k of legal) trace(k, 'property', 'property_legal_description_text');
  for (const [key, field] of [
    ['CLASS_TEXT', 'property_usage_type'],
    ['Sub_Text', 'subdivision'],
    ['YR_BUILT', 'property_structure_built_year'],
    ['LV_SQFT', 'livable_floor_area'],
    ['BLDG_SQFT', 'total_area'],
  ])
    if (property[field]) trace(key, 'property', field);
  addressTrace(site);
  if (site.city_name) trace('CITY_TEXT', 'normalized_address', 'city_name');
  for (const k of ['postal_code', 'plus_four_postal_code'])
    if (site[k]) trace('PARCEL_ZIP', 'normalized_address', k);
  if (lotNumber) trace('SUB_LOT', 'location', 'lot');
  async function writeParcel() {
    await start();
    await entity('property', property);
    await link('property_has_address', 'property', await entity('normalized_address', site));
    if (lotNumber)
      await link(
        'property_has_location',
        'property',
        await entity('location', {
          lot: lotNumber,
          township: null,
          range: null,
          section: null,
          block: null,
        }),
      );
    await link(
      'property_has_file',
      'property',
      await entity('file', { name: 'Kenton County PVA parcel', original_url: href, file_format: null }),
    );
  }
  let sale;
  if (a.RECD_DATE) {
    const parts = [a.Sale_Year, a.Sale_Month, a.Sale_Day];

    const match = typeof a.RECD_DATE === 'string' && /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(a.RECD_DATE);
    if (!match || !parts.every(Number.isInteger)) return ctx.reject('INVALID_TRANSFER_DATE');
    const date = [match[3], match[1], match[2]].join('-');
    if (
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      date < '1800-01-01' ||
      date === '1900-01-01' ||
      date === '1899-12-30' ||
      date > new Date().toISOString().slice(0, 10)
    )
      return ctx.reject('INVALID_TRANSFER_DATE');
    if (parts.join('-') !== date.split('-').map(Number).join('-'))
      return ctx.reject('CONFLICTING_TRANSFER_DATE');
    sale = { ownership_transfer_date: date };
    trace('RECD_DATE', 'sales_history', 'ownership_transfer_date');
    if (clean(a.SALE_TEXT) === 'GOOD SALE/ARMS LENGTH TRANSACTION') {
      sale.sale_type = 'TypicallyMotivated';
      trace('SALE_TEXT', 'sales_history', 'sale_type');
    }
  }
  const rings = feature.geometry?.rings;
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !Array.isArray(rings) ||
    !rings.length
  )
    return ctx.reject('INVALID_PARCEL_GEOMETRY');
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -85 ||
          p[0] > -84 ||
          p[1] < 38 ||
          p[1] > 40,
      ) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1] ||
      new Set(ring.map((p) => p.join(','))).size < 3
    )
      return ctx.reject('INVALID_PARCEL_RING');
  }
  // A single polygon cannot encode holes or multipart parcels.
  const polygon =
    rings.length === 1 ? rings[0].map(([longitude, latitude]) => ({ longitude, latitude })) : null;
  if (polygon)
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], { entity: 'geometry', field: 'polygon' });
  trace('PIDN', 'parcel', 'parcel_identifier');
  const sqft = a.GIS_SQFT,
    acre = a.GIS_ACRE;
  if (
    [sqft, acre].some((v) => v != null && (!Number.isFinite(v) || v < 0)) ||
    (sqft != null && acre != null && Math.abs(acre * 43560 - sqft) > 1)
  )
    return ctx.reject('INVALID_LOT_AREA');
  let lot;
  if (sqft >= 1 && acre > 0) {
    lot = {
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
    };
    lot.lot_area_sqft = Math.round(sqft);
    lot.lot_size_acre = acre;
    lot.lot_type = acre > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre';
    trace('GIS_ACRE', 'lot', 'lot_type');
    trace('GIS_ACRE', 'lot', 'lot_size_acre');
    trace('GIS_SQFT', 'lot', 'lot_area_sqft');
  }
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
  const stories = /^(\d{1,2}(?:\.5)?) STORY$/.exec(clean(a.Structure));
  if (stories && Number(stories[1]) > 0) {
    structure.number_of_stories = Number(stories[1]);
    trace('Structure', 'structure', 'number_of_stories');
  }
  if (clean(a.Foundation) === 'POURED') {
    structure.foundation_material = 'Poured Concrete';
    trace('Foundation', 'structure', 'foundation_material');
  }
  const basement = clean(a.BasementType);
  if (['FULL', 'PARTIAL'].includes(basement)) {
    structure.foundation_type = basement === 'FULL' ? 'Full Basement' : 'Partial Basement';
    trace('BasementType', 'structure', 'foundation_type');
  }
  let layout;
  const finish = clean(a.BasementFinish);
  if (structure.foundation_type && ['UNFINISHED', 'FINISHED'].includes(finish)) {
    layout = {
      space_type: null,
      space_type_index: null,
      flooring_material_type: null,
      size_square_feet: null,
      has_windows: null,
      window_design_type: null,
      window_material_type: null,
      window_treatment_type: null,
      is_finished: null,
      furnished: null,
      paint_condition: null,
      flooring_wear: null,
      clutter_level: null,
      visible_damage: null,
      countertop_material: null,
      cabinet_style: null,
      fixture_finish_quality: null,
      design_style: null,
      natural_light_quality: null,
      decor_elements: null,
      pool_type: null,
      pool_equipment: null,
      spa_type: null,
      safety_features: null,
      view_type: null,
      lighting_features: null,
      condition_issues: null,
      is_exterior: null,
      pool_condition: null,
      pool_surface_type: null,
      pool_water_quality: null,
    };
    layout.space_type = 'Basement';
    layout.space_type_index = '1';
    layout.is_finished = finish === 'FINISHED';
    layout.is_exterior = false;
    trace('BasementType', 'layout', 'space_type');
    trace('BasementFinish', 'layout', 'is_finished');
  }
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
  for (const [k, field, values] of [
    ['Cooling', 'cooling_system_type', { CENTRAL: 'CentralAir' }],
    [
      'HeatType',
      'heating_system_type',
      { 'HEAT PUMP': 'HeatPump', BASEBOARD: 'Baseboard', RADIANT: 'Radiant' },
    ],
    [
      'HeatSource',
      'heating_fuel_type',
      { 'NATURAL GAS': 'NaturalGas', ELECTRIC: 'Electric', OIL: 'Oil', PROPANE: 'Propane' },
    ],
  ]) {
    const val = values[clean(a[k])];
    if (val) {
      utility[field] = val;
      trace(k, 'utility', field);
    }
  }
  const deed = typeof a.DEED === 'string' && /^([A-Z]*\d+)\/(\d+)$/.exec(a.DEED);
  if (sale && deed) {
    trace('DEED', 'deed', 'book');
    trace('DEED', 'deed', 'page');
  }
  await writeParcel();
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }));
  if (polygon) await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }));
  for (const [name, obj] of Object.entries({ lot, structure, layout, utility })) {
    if (obj && Object.values(obj).some((v) => v != null))
      await link('property_has_' + name, 'property', await entity(name, obj));
  }
  if (sale) {
    await link('property_has_sales_history', 'property', await entity('sales_history', sale));
    if (deed)
      await link(
        'sales_history_has_deed',
        'sales_history',
        await entity('deed', { book: deed[1], page: deed[2] }),
      );
  }
}
