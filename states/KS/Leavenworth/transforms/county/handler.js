// Leavenworth County GIS, Parcel_Boundaries layer 0. Only request site and parcel facts.
const capture = 'parcel';
const url =
  'https://services9.arcgis.com/YvdlPN5z971EmeG3/arcgis/rest/services/Parcel_Boundaries/FeatureServer/0/query';
const fields =
  'PID,FULL_PID,Secured,SiteAddr,ACRES,LBCS,SUB_NM,SubBlock,SubLot,SubLotRange,Section,Township,Range,LOT,BLOCK';
const validPin = (id) => typeof id === 'string' && /^(?!0+$)\d{16}$/.test(id);
const query = (id) => ({
  where: ["PID='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.features) &&
    data.features.length === 1 &&
    a?.PID === id &&
    typeof a.FULL_PID === 'string' &&
    /^052-\d{3}-\d{2}-\d-\d{2}-\d{2}-\d{3}\.\d{2}-\d$/.test(a.FULL_PID) &&
    a.FULL_PID.slice(4).replace(/[-.]/g, '') === id &&
    a.Secured === 'False' &&
    fields.split(',').every((k) => Object.hasOwn(a, k)) &&
    Object.keys(a).length === fields.split(',').length
  );
}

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

const valid = validPin;
const requestId = (q) => /^PID='(\d+)'$/.exec(q?.where?.[0])?.[1];
async function transform(ctx, request, id, data) {
  if (!validResponse(data, id)) return ctx.reject('INVALID_PARCEL_RESPONSE');
  const { attributes: a, geometry } = data.features[0];
  if (fields.split(',').some((k) => k !== 'ACRES' && a[k] !== null && typeof a[k] !== 'string'))
    return ctx.reject('INVALID_PARCEL_FIELD');
  const parts = /^([^,]+), *([^,]+), *(KS) (\d{5}(?:-\d{4})?)$/.exec(clean(a.SiteAddr));
  const site = parts && address(...parts.slice(1));
  if (!site || /[\r\n]/.test(a.SiteAddr)) return ctx.reject('INVALID_SITUS');
  const acres = a.ACRES;
  if (acres !== null && (!Number.isFinite(acres) || acres < 0))
    return ctx.reject('INVALID_ACREAGE');
  const text = (x) => x?.trim() || null;
  const legal = [a.SubBlock, a.SubLot, a.SubLotRange].map(text).filter(Boolean).join(' ') || null;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  if (text(a.SUB_NM)) property.subdivision = text(a.SUB_NM);
  if (clean(a.LBCS) === 'SINGLE FAMILY RESIDENCE (DETACHED)') {
    property.property_usage_type = 'Residential';
    property.structure_form = 'SingleFamilyDetached';
  } else if (clean(a.LBCS) === 'TOWNHOUSE UNIT OR ATTACHED LVG UNIT IN MULTIFAMILY STRUCTURE')
    property.property_usage_type = 'Residential';
  else if (/^FARMING \/ RANCH OPERATION \((?:WITH|WITHOUT) IMPROVEMENTS\)$/.test(clean(a.LBCS)))
    property.property_usage_type = 'Agricultural';
  const locKeys = {
    Section: 'section',
    Range: 'range',
    Township: 'township',
    BLOCK: 'block',
    LOT: 'lot',
  };
  const location = Object.fromEntries(Object.entries(locKeys).map(([k, v]) => [v, text(a[k])]));
  // A survey join can point to just one of several lots in the legal description.
  if (/\b(?:LOTS|LTS)\b|\b(?:LT|LOT)\b.*\b(?:LT|LOT)\b/i.test(legal)) location.lot = null;
  if (/\b(?:BLOCKS|BLKS)\b|\b(?:BLK|BLOCK)\b.*\b(?:BLK|BLOCK)\b/i.test(legal))
    location.block = null;
  // Only use an unambiguous standalone block from the description when the joined field is blank.
  const describedBlock = /(?:^|,)\s*BLOCK\s+([A-Z0-9]+)\s*(?:,|$)/i.exec(a.SubBlock)?.[1];
  if (describedBlock && !/\b(?:BLOCKS|BLKS)\b|\b(?:BLK|BLOCK)\b.*\b(?:BLK|BLOCK)\b/i.test(legal)) {
    if (location.block && clean(location.block) !== clean(describedBlock))
      return ctx.reject('CONFLICTING_BLOCK');
    if (!location.block) location.block = describedBlock;
  }
  const survey = /\bS(\d{1,2}),\s*T(\d{1,2}),\s*R(\d{1,2})([EW])\b/i.exec(a.SubBlock);
  if (survey) {
    for (const [i, key] of ['section', 'township', 'range'].entries()) {
      if (location[key] && location[key].replace(/^0/, '') !== survey[i + 1].replace(/^0/, ''))
        return ctx.reject('CONFLICTING_SURVEY');
    }
    if (location.range) location.range += survey[4].toUpperCase();
  }

  const rings = geometry?.rings;
  if (!Array.isArray(rings) || !rings.length) return ctx.reject('MISSING_BOUNDARY');
  let hasHole = false,
    hasExterior = false;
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
          p[0] < -95.2 ||
          p[0] > -94.76 ||
          p[1] < 38.94 ||
          p[1] > 39.43,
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
    if (area > 0) hasHole = true;
    else hasExterior = true;
  }
  if (!hasExterior) return ctx.reject('INVALID_BOUNDARY');
  const trace = (key, entity, field) =>
    ctx.map(capture, ['features', 0, 'attributes', key], { entity, field });

  trace('PID', 'property', 'parcel_identifier');
  trace('PID', 'parcel', 'parcel_identifier');
  for (const k of ['SubBlock', 'SubLot', 'SubLotRange'])
    if (text(a[k])) trace(k, 'property', 'property_legal_description_text');
  if (property.subdivision) trace('SUB_NM', 'property', 'subdivision');
  for (const k of ['structure_form', 'property_usage_type'])
    if (property[k]) trace('LBCS', 'property', k);
  for (const [k, v] of Object.entries(locKeys))
    if (location[v] && text(a[k])) trace(k, 'location', v);
  if (location.block && describedBlock) trace('SubBlock', 'location', 'block');
  if (survey && location.range) trace('SubBlock', 'location', 'range');
  for (const [k, v] of Object.entries(site))
    if (v && !['country_code', 'county_name'].includes(k))
      trace('SiteAddr', 'normalized_address', k);
  const { entity, link } = await publish(
    ctx,
    request,
    property,
    site,
    location,
    'Leavenworth County KS GIS Parcel_Boundaries ' + id,
  );
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }));
  // One geometry per disjoint exterior. Keep polygons with holes in the
  // original evidence only, as the schema cannot encode a cutout.
  if (!hasHole)
    for (const [i, ring] of rings.entries()) {
      ctx.map(capture, ['features', 0, 'geometry', 'rings', i], {
        entity: 'geometry_' + i,
        field: 'polygon',
      });
      const polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }));
      await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }, '_' + i));
    }

  if (acres > 0) {
    for (const f of ['lot_size_acre', 'lot_area_sqft', 'lot_type']) trace('ACRES', 'lot', f);
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560) || null,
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
}
