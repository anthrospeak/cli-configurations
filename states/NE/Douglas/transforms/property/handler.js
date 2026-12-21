// Douglas County GIS, public assessor parcel layer. Project only site and physical facts.
const fields =
  'PIN,PROPERTY_A,HOUSE,STREET_DIR,STREET_NAM,STREET_TYP,APARTMENT,PROP_CITY,PROP_ZIP,SEC_TWN_RN,ADDITION_N,LOT,BLOCK,LEGAL1,LEGAL2,LEGAL3,LEGAL4,NUMBLDGS,BLDG_YRBLT,BLDG_DESC,BLDG_STORY,ACRES,SQ_FEET'.split(
    ',',
  );
const validPin = (id) =>
  typeof id === 'string' && /^(?!0{10})[0-9]{10}$/.test(id);
function request(id) {
  return {
    url: 'https://dcgis.org/server/rest/services/vector/Parcels_public/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    data.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    a?.PIN === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
const clean = (x) => (x ?? '').trim().replace(/ +/g, ' ').toUpperCase();
const invalid = Symbol('invalid');
function siteAddress(a) {
  const number = clean(a.HOUSE),
    pre = clean(a.STREET_DIR),
    name = clean(a.STREET_NAM),
    type = clean(a.STREET_TYP),
    unit = clean(a.APARTMENT),
    zip = clean(a.PROP_ZIP);
  const place = clean(a.PROP_CITY);
  // The county uses a jurisdiction label in lieu of a city on some records.
  const city = place === 'DOUGLAS COUNTY' ? '' : place;
  const suffix = 'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Plz Rd St Ter Trl Way'
    .split(' ')
    .find((s) => s.toUpperCase() === type);
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (pre && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(pre)) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /^0+$/.test(name) ||
    !suffix ||
    /\b(N|E|S|W|NE|NW|SE|SW|PO BOX|P O BOX|UNIT|APT|LOT|STE|SUITE|BLDG)\b/.test(
      name,
    ) ||
    [name, city, unit].some((x) =>
      /\b(UNKNOWN|NONE|NULL|N A|UNASSIGNED|VACANT|MULTIPLE|VARIOUS|NO ADDRESS|UNNAMED|TBD|REDACTED|NA|X+)\b/.test(
        x.replaceAll('.', ''),
      ),
    ) ||
    (city && (!/^[A-Z][A-Z '-]+$/.test(city) || /\bCOUNTY\b/.test(city))) ||
    (zip && !/^68[01]\d{2}(-\d{4})?$/.test(zip)) ||
    (unit && (!/^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalid;
  // Never discard unparsed text on the combined property line, including possible units.
  const street = [number, pre, name, type].filter(Boolean).join(' ');
  if (clean(a.PROPERTY_A) !== street) throw invalid;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    county_name: 'Douglas',
    state_code: 'NE',
    country_code: 'US',
    route_number: null,
  };
}

// Outward-rounded Census extent for 31055, WGS84. Only closed exterior rings
// can stand alone as Lexicon polygons. Do not turn a hole into an extra parcel.
function inCountyBounds(x, y) {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= -96.48 &&
    x <= -95.87 &&
    y >= 41.18 &&
    y <= 41.4
  );
}
function boundaries(feature) {
  const c = feature.centroid,
    rings = feature.geometry?.rings;
  if (!inCountyBounds(c?.x, c?.y) || !Array.isArray(rings) || !rings.length)
    throw invalid;
  let left = Infinity,
    right = -Infinity,
    bottom = Infinity,
    top = -Infinity;
  const polygons = rings.map((ring) => {
    if (!Array.isArray(ring) || ring.length < 4) throw invalid;
    let area = 0;
    for (const [i, p] of ring.entries()) {
      if (!Array.isArray(p) || p.length !== 2 || !inCountyBounds(...p))
        throw invalid;
      const [x, y] = p;
      left = Math.min(left, x);
      right = Math.max(right, x);
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
      if (i) area += (x - ring[i - 1][0]) * (y + ring[i - 1][1]);
    }
    if (area <= 0 || ring[0].join() !== ring.at(-1).join()) throw invalid;
    return ring.map(([longitude, latitude]) => ({ longitude, latitude }));
  });
  if (c.x < left || c.x > right || c.y < bottom || c.y > top) throw invalid;
  return polygons;
}
function physical(a) {
  const count = a.NUMBLDGS,
    year = a.BLDG_YRBLT,
    stories = a.BLDG_STORY;
  for (const n of [count, year, stories, a.SQ_FEET, a.ACRES])
    if (n !== null && (!Number.isFinite(n) || n < 0)) throw invalid;
  if (
    (count !== null && !Number.isSafeInteger(count)) ||
    (year && (!Number.isInteger(year) || year < 1800 || year > 2026)) ||
    (count === 0 && (year || stories))
  )
    throw invalid;
  const property = { property_type: 'LandParcel', parcel_identifier: a.PIN };
  const addition = clean(a.ADDITION_N);
  if (addition && addition !== 'LANDS') property.subdivision = addition;
  const parts = ['LEGAL1', 'LEGAL2', 'LEGAL3', 'LEGAL4']
    .map((k) => a[k]?.trim())
    .filter(Boolean);
  const label = (v) => (v && !/^0+$/.test(v) ? v : null);
  const lot = label(clean(a.LOT)),
    block = label(clean(a.BLOCK));
  const str = clean(a.SEC_TWN_RN);
  if (str && !/^(0[1-9]|[12]\d|3[0-6])-\d\d-\d\d$/.test(str)) throw invalid;
  const [section, township, range] = str ? str.split('-') : [null, null, null];
  const legal = [
    property.subdivision,
    lot && 'LOT ' + lot,
    block && 'BLOCK ' + block,
    str && 'SEC-TWN-RNG ' + str,
    ...parts,
  ].filter(Boolean);
  if (legal.length)
    property.property_legal_description_text = legal.join(' | ');
  const location = { lot, block, section, township, range };
  // One building detail line cannot characterize a multi-building PIN.
  let structure = null;
  if (count) {
    structure = {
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
      number_of_buildings: count,
    };
    if (count === 1) {
      if (year) property.property_structure_built_year = year;
      if (stories) structure.number_of_stories = stories;
      if (clean(a.BLDG_DESC) === 'RANCH')
        structure.architectural_style_type = 'Ranch';
    }
  }
  let land = null;
  const sqft = a.SQ_FEET,
    acres = a.ACRES;
  // The assessor reports acres to hundredths and sometimes fractional square feet.
  if (sqft && acres && Math.abs(sqft - 43560 * acres) > 436) throw invalid;
  if (sqft || acres) {
    if (sqft && sqft < 1) throw invalid;
    land = {
      lot_area_sqft: sqft ? Math.round(sqft) : null,
      lot_size_acre: acres || null,
      lot_type: sqft
        ? sqft > 10890
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre'
        : null,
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
    };
  }
  return { property, location, structure, land };
}
function sameRequest(actual, expected) {
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.headers == null &&
    actual.json == null &&
    actual.body == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const [capture] = archive.captures;
  if (archive.captures.length !== 1 || capture?.name !== 'parcels')
    return ctx.reject('INVALID_CAPTURE_SET');
  const document = ctx.input.capture_documents?.parcels;
  if (!document) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const req = capture.request,
    where = req?.multiValueQueryString?.where?.[0];
  const id = /^PIN='([0-9]{10})'$/.exec(where)?.[1];
  if (
    !validPin(id) ||
    !sameRequest(req, request(id)) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('REQUEST_CONFLICT');
  const raw = ctx.readCaptureBytes('parcels').toString();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return ctx.reject('INVALID_JSON');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('SOURCE_TEMPORARY');
  if (!exact(data, id)) return ctx.reject('INVALID_PARCEL_RESPONSE');
  const feature = data.features[0],
    a = feature.attributes;
  if (
    fields.some(
      (k) =>
        !['NUMBLDGS', 'BLDG_YRBLT', 'BLDG_STORY', 'SQ_FEET', 'ACRES'].includes(
          k,
        ) &&
        a[k] != null &&
        (typeof a[k] !== 'string' || /[\r\n]/.test(a[k])),
    )
  )
    return ctx.reject('INVALID_TEXT_FIELD');
  if (
    [
      'PROPERTY_A',
      'HOUSE',
      'STREET_DIR',
      'STREET_NAM',
      'STREET_TYP',
      'APARTMENT',
    ].every((k) => !clean(a[k]))
  )
    return ctx.skip('NO_SITUS');
  let site, polygons, facts;
  try {
    site = siteAddress(a);
    polygons = boundaries(feature);
    facts = physical(a);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_PARCEL_FACTS');
    throw e;
  }
  const { property, location, structure, land } = facts;
  location.latitude = feature.centroid.y;
  location.longitude = feature.centroid.x;
  const file = {
    name: 'Douglas County GIS – Assessor parcel ' + id,
    original_url:
      req.url +
      '?' +
      Object.entries(req.multiValueQueryString)
        .map(
          ([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'),
        )
        .join('&'),
  };
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  for (const [field, key] of Object.entries({
    street_number: 'HOUSE',
    street_name: 'STREET_NAM',
    street_suffix_type: 'STREET_TYP',
    street_pre_directional_text: 'STREET_DIR',
    unit_identifier: 'APARTMENT',
    city_name: 'PROP_CITY',
    postal_code: 'PROP_ZIP',
    plus_four_postal_code: 'PROP_ZIP',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  trace('PIN', 'property', 'parcel_identifier');
  trace('PIN', 'parcel', 'parcel_identifier');
  if (property.subdivision) trace('ADDITION_N', 'property', 'subdivision');
  if (property.property_structure_built_year)
    trace('BLDG_YRBLT', 'property', 'property_structure_built_year');
  for (const k of [
    'ADDITION_N',
    'LOT',
    'BLOCK',
    'SEC_TWN_RN',
    'LEGAL1',
    'LEGAL2',
    'LEGAL3',
    'LEGAL4',
  ]) {
    if (
      clean(a[k]) &&
      property.property_legal_description_text &&
      (k !== 'ADDITION_N' || property.subdivision) &&
      (!['LOT', 'BLOCK'].includes(k) || location[k.toLowerCase()])
    )
      trace(k, 'property', 'property_legal_description_text');
  }
  for (const [field, key] of Object.entries({
    section: 'SEC_TWN_RN',
    township: 'SEC_TWN_RN',
    range: 'SEC_TWN_RN',
    lot: 'LOT',
    block: 'BLOCK',
  }))
    if (location[field]) trace(key, 'location', field);
  for (const [key, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcels', ['features', 0, 'centroid', key], {
      entity: 'location',
      field,
    });
  for (const [field, key] of Object.entries({
    number_of_buildings: 'NUMBLDGS',
    number_of_stories: 'BLDG_STORY',
    architectural_style_type: 'BLDG_DESC',
  }))
    if (structure?.[field]) trace(key, 'structure', field);
  for (const field of ['lot_area_sqft', 'lot_type', 'lot_size_acre'])
    if (land?.[field])
      trace(field === 'lot_size_acre' ? 'ACRES' : 'SQ_FEET', 'lot', field);
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const source = 'source_http_request_parcels';
  async function entity(type, value, name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  await ctx.writeJson(source, req);
  await link('source_http_request_has_source_document', source, document);
  await entity('property', property);
  for (const [rel, type, value] of [
    ['address', 'normalized_address', site],
    ['location', 'location', location],
    ['file', 'file', file],
    ['parcel', 'parcel', { parcel_identifier: id }],
    ['structure', 'structure', structure],
    ['lot', 'lot', land],
  ])
    if (value)
      await link('property_has_' + rel, 'property', await entity(type, value));
  for (const [i, polygon] of polygons.entries()) {
    const name = 'geometry_' + i;
    ctx.map('parcels', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    });
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', { polygon }, name),
    );
  }
}
