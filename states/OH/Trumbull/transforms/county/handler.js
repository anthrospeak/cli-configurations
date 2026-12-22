// Ohio Geographically Referenced Information Program (OGRIP), statewide public view.
const url =
  'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query';
const fields =
  'County,LocalParcelID,StateParcelID,StateLUC,SitusAddressAll,LandArea,CurrentTo,Shape__Area';
const validPin = (id) => typeof id === 'string' && /^\d{2}-\d{6}$/.test(id) && id !== '00-000000';
const query = (id) => ({
  where: ["County='Trumbull' AND LocalParcelID='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['32'],
  f: ['json'],
});

// A parcel may be divided into multiple polygons. Require the same facts on every part.
function validResponse(data, id) {
  const rows = data?.features;
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    data?.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 32
  )
    return false;
  const first = rows[0]?.attributes;
  if (
    first?.County !== 'Trumbull' ||
    first.LocalParcelID !== id ||
    first.StateParcelID !== '39155-' + id
  )
    return false;
  const keys = fields.split(',');
  return rows.every((row) => {
    const a = row?.attributes;
    return (
      a &&
      Object.keys(a).length === keys.length &&
      keys.every((key) => Object.hasOwn(a, key) && (key === 'Shape__Area' || a[key] === first[key]))
    );
  });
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
// Trumbull supplies street-only situs lines. Keep missing suffix and locality fields null.
function situs(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return null;
  const line = value.trim().toUpperCase().replace(/ +/g, ' ');
  const marker = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = marker.exec(line)?.[1] ?? null;
  const words = line.replace(marker, '').split(' ');
  const number = words.shift();
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const type = words.length > 1 ? suffix(words.at(-1)) : null;
  if (type) words.pop();
  const pre = direction.test(words[0]) && words.length > 1 ? words.shift() : null;
  const street = words.join(' ');
  const route = /^(?:SR|US|STATE ROUTE|US ROUTE) (\d+[A-Z]?)$/.exec(street);
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (!type && !route && words.length !== 1) ||
    words.slice(1).some((w) => suffix(w)) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    (!route && (!/[A-Z]/.test(street) || /\b\d+\b/.test(street))) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|NONE|TBD|NA|NULL|BOX|UNAVAILABLE|MISSING|REDACTED|ADDRESS|NO NAME|NO STREET|PENDING|UNDEFINED|X+|UNNAMED|VACANT|UNASSIGNED|BLDG|LOT|APT|STE|UNIT|SUITE|VARIOUS|MULTIPLE|AND|OR)\b/.test(
      street.replaceAll('.', ''),
    ) ||
    (unit && /^(?:0+|NONE|NULL|UNKNOWN|TBD)$/.test(unit))
  )
    return null;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type ?? null,
    unit_identifier: unit,
    route_number: route?.[1] ?? null,
    city_name: null,
    county_name: 'Trumbull',
    state_code: 'OH',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  };
}

const capture = 'parcels';
const requestPin = (q) =>
  /^County='Trumbull' AND LocalParcelID='([^']+)'$/.exec(q?.where?.[0])?.[1];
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
  if (
    (archiveId != null && archiveId !== id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('CONFLICTING_REQUEST_ID');
  const expected = query(id);
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    return ctx.reject('INVALID_QUERY');
  const encoded = Object.entries(expected)
    .map(
      ([key, [value]]) =>
        key + '=' + encodeURIComponent(value).replaceAll("'", '%27').replaceAll('%20', '+'),
    )
    .join('&');
  if (ctx.input.captures.sourceUrl !== url + '?' + encoded)
    return ctx.reject('CONFLICTING_SOURCE_URL');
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
async function transform(ctx, request, id, data) {
  const a = data.features[0].attributes;
  if (
    a.SitusAddressAll == null ||
    (typeof a.SitusAddressAll === 'string' && /^(?:0+\b|$)/.test(a.SitusAddressAll.trim()))
  )
    return ctx.skip('NO_NUMBERED_SITE');
  const site = situs(a.SitusAddressAll);
  if (!site) return ctx.reject('INVALID_SITUS');
  if (a.StateLUC !== null && typeof a.StateLUC !== 'string') return ctx.reject('INVALID_LAND_USE');
  if (
    data.geometryProperties?.shapeAreaFieldName !== 'Shape__Area' ||
    data.geometryProperties.units !== 'esriFeet'
  )
    return ctx.reject('UNKNOWN_AREA_UNITS');
  if (/^550:|\bCONDO/i.test(a.StateLUC) && !site.unit_identifier) return ctx.reject('MISSING_UNIT');
  const inside = (x, y) =>
    Number.isFinite(x) && Number.isFinite(y) && x >= -81.1 && x <= -80.45 && y >= 41.1 && y <= 41.6;
  let areaFeet = 0;
  const parts = [];
  const seen = new Set();
  for (const [i, feature] of data.features.entries()) {
    if (!inside(feature.centroid?.x, feature.centroid?.y)) return ctx.reject('INVALID_CENTROID');
    const size = feature.attributes.Shape__Area;
    if (!Number.isFinite(size) || size <= 0) return ctx.reject('INVALID_LOT_AREA');
    areaFeet += size;
    const rings = feature.geometry?.rings;
    if (!Array.isArray(rings) || !rings.length) return ctx.reject('MISSING_BOUNDARY');
    let exteriors = 0;
    for (const ring of rings) {
      if (
        !Array.isArray(ring) ||
        ring.length < 4 ||
        ring.some((p) => !Array.isArray(p) || p.length !== 2 || !inside(...p)) ||
        JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1))
      )
        return ctx.reject('INVALID_BOUNDARY');
      const key = ring
        .slice(0, -1)
        .map((p) => p.join())
        .sort()
        .join('|');
      if (seen.has(key)) return ctx.reject('DUPLICATE_BOUNDARY');
      seen.add(key);
      const [x, y] = ring[0];
      let area = 0;
      for (let k = 1; k < ring.length; k++)
        area += (ring[k - 1][0] - x) * (ring[k][1] - y) - (ring[k][0] - x) * (ring[k - 1][1] - y);
      if (!area) return ctx.reject('INVALID_BOUNDARY');
      if (area < 0) exteriors++;
    }
    // The polygon entity cannot express interior exclusions. Retain those features in the capture.
    if (!exteriors) return ctx.reject('INVALID_BOUNDARY');
    if (exteriors === rings.length) rings.forEach((ring, j) => parts.push({ ring, i, j }));
  }
  const sqft = Math.round(areaFeet);
  if (!Number.isSafeInteger(sqft) || sqft < 1) return ctx.reject('INVALID_LOT_AREA');
  const usage = { Res: 'Residential', Com: 'Commercial', Ind: 'Industrial', Agr: 'Agricultural' }[
    /^\d{3}: (Res|Com|Ind|Agr)-/.exec(a.StateLUC)?.[1]
  ];
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  if (usage) property.property_usage_type = usage;
  if (a.StateLUC === '510: Res-Single Family') property.number_of_units = 1;
  if (a.StateLUC === '500: Res-Vacant Land') property.build_status = 'VacantLand';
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
  trace('LocalParcelID', 'property', 'parcel_identifier');
  trace('LocalParcelID', 'parcel', 'parcel_identifier');
  for (const field of ['property_usage_type', 'number_of_units', 'build_status'])
    if (property[field]) trace('StateLUC', 'property', field);
  trace('County', 'normalized_address', 'county_name');
  trace('StateParcelID', 'normalized_address', 'state_code');
  for (const [key, val] of Object.entries(site))
    if (val && !['county_name', 'state_code', 'country_code'].includes(key))
      trace('SitusAddressAll', 'normalized_address', key);
  await ctx.writeJson(source, request);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents[capture],
  );
  await entity('property', property);
  // A centroid of one part does not locate the entire parcel.
  const point = {};
  if (data.features.length === 1) {
    for (const [axis, field] of [
      ['x', 'longitude'],
      ['y', 'latitude'],
    ]) {
      point[field] = data.features[0].centroid[axis];
      ctx.map(capture, ['features', 0, 'centroid', axis], { entity: 'location', field });
    }
  }
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      ...point,
      section: null,
      range: null,
      township: null,
      block: null,
      lot: null,
    }),
  );
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'OGRIP Ohio Statewide Parcels Public View, Trumbull County',
      original_url: 'https://www.arcgis.com/home/item.html?id=26ab5fad8d5d4258a7492a14de83bc0e',
    }),
  );
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }));
  for (const { i, j, ring } of parts) {
    const index = '_' + i + '_' + j;
    ctx.map(capture, ['features', i, 'geometry', 'rings', j], {
      entity: 'geometry' + index,
      field: 'polygon',
    });
    const polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }));
    await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }, index));
  }
  // Use the measured polygon area in square feet. LandArea has no published unit.
  for (const i of data.features.keys())
    for (const field of ['lot_area_sqft', 'lot_type'])
      ctx.map(capture, ['features', i, 'attributes', 'Shape__Area'], { entity: 'lot', field });
  await link(
    'property_has_lot',
    'property',
    await entity('lot', {
      lot_area_sqft: sqft,
      lot_size_acre: null,
      lot_type: areaFeet > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
