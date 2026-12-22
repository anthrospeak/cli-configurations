// ALTID is the hyphenated county map number used by the parcel seeds.
const pin = (id) =>
  typeof id === 'string' &&
  id.length <= 32 &&
  /^[A-Z0-9]+(?:[. -][A-Z0-9]+)*-[A-Z0-9]+(?:[. -][A-Z0-9]+)*$/.test(id);
const fields =
  'ALTID,PARID,ParcelNumber,PHYSICALADDRESS,PHYSICALCITY,PHYSICALZIP,UNIT,ADRNO,ADRSTR,LEGAL1,LEGAL2,LEGAL3,SUBLOT,SUBDIVISION,ZONING,PROPERTYTYPE,LEGALACRES,LANDWIDTH,LANDDEPTH,TOTALCARDS,YEARBUILT,EFFECTIVEYEAR,STORYHEIGHT,VALUEYEAR,TAXMARKETVALUE,TOTALEXEMPTIONS,TOTALTAXABLEVALUE,DEFERREDVALUE,FINALFULLLANDVALUE,FINALFULLBUILDINGVALUE,F2025_Assessed_Value,F2026_Assessed_Value,SALEBOOK,SALEPAGE,SALEDATE'.split(
    ',',
  );
function query(id) {
  return {
    method: 'GET',
    url: 'https://services7.arcgis.com/RLKshC6KfXm2kCVy/arcgis/rest/services/RevalParcelValues2526/FeatureServer/0/query',
    multiValueQueryString: {
      where: ["ALTID='" + id + "'"],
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
    a?.ALTID === id &&
    typeof a.PARID === 'string' &&
    /^\d{6}$/.test(a.PARID) &&
    (a.ParcelNumber === a.PARID ||
      (a.ParcelNumber == null &&
        a.F2025_Assessed_Value == null &&
        a.F2026_Assessed_Value == null)) &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
const clean = (value) =>
  typeof value === 'string'
    ? value.trim().replace(/\s+/g, ' ').toUpperCase()
    : '';
const suffixes =
  'Rd St Ln Dr Ct Trl Ave Way Cir Pl Blvd Loop Ter Hwy Path Run Trce Pkwy Sq Xing Pt Cv Aly Park Ext Bnd Walk Vw Crk Grv Holw Mnr Mtn Rdg Hl Lndg'.split(
    ' ',
  );
const long = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  DRIVE: 'Dr',
  COURT: 'Ct',
  TRAIL: 'Trl',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  PLACE: 'Pl',
  BOULEVARD: 'Blvd',
  TERRACE: 'Ter',
  HIGHWAY: 'Hwy',
  PARKWAY: 'Pkwy',
  POINT: 'Pt',
  COVE: 'Cv',
  LANDING: 'Lndg',
};
function direction(s) {
  if (/^(N|NE|E|SE|S|SW|W|NW)$/.test(s)) return s;
  return { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' }[s];
}
const invalid =
  /\b(?:BOX|UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|UNAVAILABLE|VACANT|MULTIPLE|VARIOUS|MISSING|NOT AVAILABLE|REDACTED|NA|TBA|UNK|TEST)\b/;
function address(raw, town, postal, unitText) {
  if (
    [raw, town, postal, unitText].some(
      (v) => v != null && (typeof v !== 'string' || /[\r\n]/.test(v)),
    )
  )
    return null;
  const line = clean(raw),
    city = clean(town),
    zip = clean(postal);
  if (
    invalid.test(line) ||
    invalid.test(city) ||
    (city && !/^[A-Z][A-Z '.-]+$/.test(city)) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip))
  )
    return null;
  const match =
    /^(0*[1-9]\d{0,5}[A-Z]?) (.+?)(?: (?:APT |UNIT:? |STE |SUITE |#\s*)([A-Z0-9-]+))?$/.exec(
      line,
    );
  if (!match) return null;
  const [, number, street, inline] = match;
  const separate = clean(unitText).replace(
    /^(?:APT |UNIT:? |STE |SUITE |#\s*)/,
    '',
  );
  const unit = inline || separate;
  if (
    (clean(unitText) && !separate) ||
    /^(?:UNIT|APT|STE|SUITE)$/.test(separate) ||
    (inline && separate && inline !== separate) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        invalid.test(unit) ||
        /^0+$/.test(unit)))
  )
    return null;
  const parts = street.split(' ');
  const pre = direction(parts[0]) || null,
    post = direction(parts.at(-1)) || null;
  if (pre) parts.shift();
  if (post) parts.pop();
  const suffix =
    long[parts.at(-1)] ||
    suffixes.find((s) => s.toUpperCase() === parts.at(-1)) ||
    null;
  if (suffix) parts.pop();
  const name = parts.join(' ');
  const route = /^(?:US |NC )?HWY (\d+[A-Z]?)$/.exec(name);
  if (
    !route &&
    (!suffix ||
      !/^[A-Z][A-Z '.-]*$/.test(name) ||
      /\b(?:APT|UNIT|LOT|STE|SUITE|BLDG|AND|OR|RD|LN|DR|CT|STREET|ROAD)\b/.test(
        name,
      ) ||
      parts.some(direction))
  )
    return null;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Onslow',
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    route_number: route?.[1] || null,
    unit_identifier: unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  };
}
function matches(req, id, url) {
  const expected = query(id),
    q = req?.multiValueQueryString;
  if (
    req?.url !== expected.url ||
    req.method !== 'GET' ||
    req.body != null ||
    req.headers != null ||
    req.json != null ||
    !q ||
    Object.keys(q).length !==
      Object.keys(expected.multiValueQueryString).length ||
    !Object.entries(expected.multiValueQueryString).every(
      ([key, v]) =>
        Array.isArray(q[key]) && q[key].length === 1 && q[key][0] === v[0],
    )
  )
    return false;
  return (
    url ===
    req.url +
      '?' +
      Object.entries(q)
        .map(
          ([key, v]) =>
            key +
            '=' +
            encodeURIComponent(v[0]).replace(/%20/g, '+').replace(/'/g, '%27'),
        )
        .join('&')
  );
}
const point = (p) =>
  Number.isFinite(p?.x) &&
  Number.isFinite(p?.y) &&
  p.x > -78 &&
  p.x < -76.8 &&
  p.y > 34.3 &&
  p.y < 35.2;
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    caps = archive?.captures;
  if (!Array.isArray(caps) || !ctx.input.capture_documents?.parcel)
    return ctx.block('UNSUPPORTED_ARCHIVE');
  if (caps.length !== 1 || caps[0]?.name !== 'parcel')
    return ctx.reject('INVALID_CAPTURE_SET');
  const req = caps[0].request;
  const id =
    archive.request_identifier ??
    /^ALTID='([^']+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
  if (
    !pin(id) ||
    !matches(req, id, archive.sourceUrl) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH');
  const raw = await ctx.readCapture('parcel');
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return ctx.reject('MALFORMED_CAPTURE');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('SERVICE_UNAVAILABLE');
  if (!exact(data, id)) return ctx.reject('INVALID_PARCEL');
  const { attributes: a, centroid, geometry } = data.features[0];
  if (a.PHYSICALADDRESS != null && typeof a.PHYSICALADDRESS !== 'string')
    return ctx.reject('INVALID_SITUS');
  if (!clean(a.PHYSICALADDRESS)) return ctx.skip('NO_SITUS');
  const site = address(
    a.PHYSICALADDRESS,
    a.PHYSICALCITY,
    a.PHYSICALZIP,
    a.UNIT,
  );
  if (
    !site ||
    (a.ADRNO != null && String(a.ADRNO) !== site.street_number) ||
    (a.ADRSTR != null &&
      (typeof a.ADRSTR !== 'string' || clean(a.ADRSTR) !== site.street_name))
  )
    return ctx.reject('INVALID_SITUS');
  if (data.spatialReference?.wkid !== 4326 || !point(centroid))
    return ctx.reject('INVALID_CENTROID');
  const legalKeys = ['LEGAL1', 'LEGAL2', 'LEGAL3'];
  if (
    [...legalKeys, 'SUBDIVISION', 'ZONING', 'SUBLOT', 'PROPERTYTYPE'].some(
      (k) => a[k] != null && typeof a[k] !== 'string',
    )
  )
    return ctx.reject('INVALID_PROPERTY_TEXT');
  const legal = legalKeys
    .map((k) => a[k]?.trim())
    .filter(Boolean)
    .join(' ');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  };
  const use = { R: 'Residential', C: 'Commercial' }[clean(a.PROPERTYTYPE)];
  if (use) property.property_usage_type = use;
  if (
    clean(a.SUBDIVISION) &&
    clean(a.SUBDIVISION) !== 'NO SUBDIVISION RECORDED' &&
    !invalid.test(clean(a.SUBDIVISION))
  )
    property.subdivision = a.SUBDIVISION.trim();
  if (clean(a.ZONING) && !invalid.test(clean(a.ZONING)))
    property.zoning = a.ZONING.trim();
  if (
    a.TOTALCARDS != null &&
    (!Number.isSafeInteger(a.TOTALCARDS) || a.TOTALCARDS < 0)
  )
    return ctx.reject('INVALID_CARD_COUNT');
  if (a.TOTALCARDS === 1 && a.YEARBUILT != null && a.YEARBUILT !== 0) {
    if (
      !Number.isInteger(a.YEARBUILT) ||
      a.YEARBUILT < 1600 ||
      a.YEARBUILT > 2026
    )
      return ctx.reject('INVALID_STRUCTURE_YEAR');
    property.property_structure_built_year = a.YEARBUILT;
    property.build_status = 'Improved';
    if (a.EFFECTIVEYEAR != null && a.EFFECTIVEYEAR !== 0) {
      if (
        !Number.isInteger(a.EFFECTIVEYEAR) ||
        a.EFFECTIVEYEAR < a.YEARBUILT ||
        a.EFFECTIVEYEAR > 2026
      )
        return ctx.reject('INVALID_EFFECTIVE_YEAR');
      property.property_effective_built_year = a.EFFECTIVEYEAR;
    }
  }
  // Only one explicit lot token at the beginning of the legal description.
  const lotToken = /^L(\d+[A-Z]?)\b(?: |$)/.exec(clean(a.LEGAL1))?.[1];
  const single =
    lotToken &&
    !/\b(?:L\d+|AND|THRU|TO)\b|[&,]/.test(
      clean(legal).slice(lotToken.length + 1),
    )
      ? lotToken
      : null;
  const sublot = clean(a.SUBLOT);
  if (sublot && single && sublot !== single)
    return ctx.reject('CONFLICTING_LOT');
  const location = {
    longitude: centroid.x,
    latitude: centroid.y,
    section: null,
    township: null,
    range: null,
    block: null,
    lot: sublot ? (/^[0-9]+[A-Z]?$/.test(sublot) ? sublot : null) : single,
  };
  const rings = geometry?.rings;
  if (
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (ring) =>
        !Array.isArray(ring) ||
        ring.length < 4 ||
        ring.some(
          (p) =>
            !Array.isArray(p) || p.length !== 2 || !point({ x: p[0], y: p[1] }),
        ) ||
        ring[0].join() !== ring.at(-1).join() ||
        new Set(ring.map((p) => p.join())).size < 3,
    )
  )
    return ctx.reject('INVALID_BOUNDARY');
  if (
    a.LEGALACRES != null &&
    (!Number.isFinite(a.LEGALACRES) || a.LEGALACRES < 0)
  )
    return ctx.reject('INVALID_ACREAGE');
  // Esri exterior rings are clockwise. Publishing a hole as another polygon
  // would add land to the parcel. Keep those boundaries in the capture only.
  let hasHole = false,
    hasExterior = false;
  for (const ring of rings) {
    const [x, y] = ring[0];
    let area = 0;
    for (let i = 1; i < ring.length; i++) {
      const [u, v] = ring[i - 1],
        [s, t] = ring[i];
      area += (u - x) * (t - y) - (s - x) * (v - y);
    }
    if (area === 0) return ctx.reject('DEGENERATE_BOUNDARY');
    if (area > 0) hasHole = true;
    else hasExterior = true;
  }
  if (!hasExterior) return ctx.reject('INVALID_RING_ORIENTATION');
  if (
    [a.LANDWIDTH, a.LANDDEPTH].some(
      (v) => v != null && (!Number.isFinite(v) || v < 0),
    )
  )
    return ctx.reject('INVALID_DIMENSIONS');
  const stories = a.TOTALCARDS === 1 ? a.STORYHEIGHT : null;
  if (stories != null && (!Number.isFinite(stories) || stories < 0))
    return ctx.reject('INVALID_STORIES');
  const source = 'source_http_request_parcel';
  let n = 0;
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + ++n });
  const trace = (k, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', k], { entity, field });
  async function put(type, value, key = type) {
    await ctx.writeJson(key, value);
    await link(type + '_has_source_http_request', key, source);
    return key;
  }
  await ctx.writeJson(source, req);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents.parcel,
  );
  for (const [field, k] of Object.entries({
    parcel_identifier: 'ALTID',
    property_usage_type: 'PROPERTYTYPE',
    build_status: 'YEARBUILT',
    property_structure_built_year: 'YEARBUILT',
    property_effective_built_year: 'EFFECTIVEYEAR',
    subdivision: 'SUBDIVISION',
    zoning: 'ZONING',
  }))
    if (property[field] != null) trace(k, 'property', field);
  for (const k of legalKeys)
    if (clean(a[k])) trace(k, 'property', 'property_legal_description_text');
  if (location.lot) trace(sublot ? 'SUBLOT' : 'LEGAL1', 'location', 'lot');
  for (const [k, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', k], {
      entity: 'location',
      field,
    });
  const siteKeys = {
    city_name: 'PHYSICALCITY',
    postal_code: 'PHYSICALZIP',
    plus_four_postal_code: 'PHYSICALZIP',
    unit_identifier: clean(a.UNIT) ? 'UNIT' : 'PHYSICALADDRESS',
  };
  for (const [key, value] of Object.entries(site))
    if (value && !['country_code', 'state_code', 'county_name'].includes(key))
      trace(siteKeys[key] || 'PHYSICALADDRESS', 'normalized_address', key);
  await put('property', property);
  await link(
    'property_has_address',
    'property',
    await put('normalized_address', site),
  );
  await link(
    'property_has_location',
    'property',
    await put('location', location),
  );
  await link(
    'property_has_file',
    'property',
    await put('file', {
      name: 'Onslow revaluation ' + id + '.json',
      original_url: archive.sourceUrl,
    }),
  );
  trace('ALTID', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await put('parcel', { parcel_identifier: id }),
  );
  if (!hasHole)
    for (const [index, ring] of rings.entries()) {
      const key = 'geometry_' + index;
      ctx.map('parcel', ['features', 0, 'geometry', 'rings', index], {
        entity: key,
        field: 'polygon',
      });
      const polygon = ring.map(([longitude, latitude]) => ({
        longitude,
        latitude,
      }));
      await link(
        'parcel_has_geometry',
        'parcel',
        await put('geometry', { polygon }, key),
      );
    }
  if (stories > 0) {
    trace('STORYHEIGHT', 'structure', 'number_of_stories');
    const structure = Object.fromEntries(
      'architectural_style_type,attachment_type,exterior_wall_material_primary,exterior_wall_material_secondary,exterior_wall_condition,exterior_wall_insulation_type,flooring_material_primary,flooring_material_secondary,subfloor_material,flooring_condition,interior_wall_structure_material,interior_wall_surface_material_primary,interior_wall_surface_material_secondary,interior_wall_finish_primary,interior_wall_finish_secondary,interior_wall_condition,roof_covering_material,roof_underlayment_type,roof_structure_material,roof_design_type,roof_condition,roof_age_years,gutters_material,gutters_condition,roof_material_type,foundation_type,foundation_material,foundation_waterproofing,foundation_condition,ceiling_structure_material,ceiling_surface_material,ceiling_insulation_type,ceiling_height_average,ceiling_condition,exterior_door_material,interior_door_material,window_frame_material,window_glazing_type,window_operation_type,window_screen_material,primary_framing_material,secondary_framing_material,structural_damage_indicators'
        .split(',')
        .map((k) => [k, null]),
    );
    structure.number_of_stories = stories;
    await link(
      'property_has_structure',
      'property',
      await put('structure', structure),
    );
  }
  if (a.LEGALACRES > 0) {
    if (a.LANDDEPTH) trace('LANDDEPTH', 'lot', 'lot_length_feet');
    if (a.LANDWIDTH) trace('LANDWIDTH', 'lot', 'lot_width_feet');
    trace('LEGALACRES', 'lot', 'lot_size_acre');
    trace('LEGALACRES', 'lot', 'lot_type');
    await link(
      'property_has_lot',
      'property',
      await put('lot', {
        lot_size_acre: a.LEGALACRES,
        lot_type:
          a.LEGALACRES > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
        lot_length_feet: a.LANDDEPTH || null,
        lot_width_feet: a.LANDWIDTH || null,
        lot_area_sqft: null,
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
}
