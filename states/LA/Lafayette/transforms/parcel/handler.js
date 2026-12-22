const required = ['parcels'];
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const placeholder =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit].some((x) => placeholder.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|BLK|BLOCK|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY|BAYOU)$/.test(name) &&
      !/^(?:LA |US |LOUISIANA )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalid;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: null,
    state_code: 'LA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number:
      /^(?:LA |US |LOUISIANA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

// LCG publishes one street line, sometimes followed by a trailing comma.
// Reject block references, ranges and multiple locations rather than choosing a site.
function siteAddress(raw) {
  if (typeof raw !== 'string' || /[\r\n]/.test(raw)) throw invalid;
  const line = clean(raw).replace(/,$/, '').trim();
  const marker =
    / (?:# ?|(?:UNIT|APT|SUITE|STE) #? ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HIGHWAY|HWY|ROUTE) #/.test(line)) throw invalid;
  const unit = marker.exec(line)?.[1] || '';
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : '';
  const post =
    words.length > 2 && direction.test(words.at(-1)) ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(number, pre, words.join(' '), type, post, unit),
    county_name: 'Lafayette',
  };
}
function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.body == null &&
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

const invalid = Symbol('invalid'),
  transient = Symbol('transient');
function evidence(ctx, name, expected) {
  const capture = ctx.input.captures.captures.find((c) => c.name === name);
  if (!sameRequest(capture?.request, expected)) throw invalid;
  const text = ctx.readCaptureBytes(name).toString();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) throw transient;
  if (!data || data.error || data.exceededTransferLimit) throw invalid;
  return data;
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const names = archive.captures.map((c) => c?.name).sort();
  if (
    names.length !== required.length ||
    names.some((n, i) => n !== required[i])
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (names.some((n) => !ctx.input.capture_documents?.[n]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  let record;
  try {
    record = verify(ctx, archive);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    if (e === transient) return ctx.retry('SOURCE_TEMPORARY');
    throw e;
  }
  if (record.skip) return ctx.skip(record.skip);
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const req = (n) => 'source_http_request_' + n;
  for (const c of archive.captures) {
    await ctx.writeJson(req(c.name), c.request);
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    );
  }
  async function entity(type, value, source = required[0], name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, req(source));
    return name;
  }
  await write(ctx, record, entity, link);
}

// ArcGIS outer rings are clockwise. Do not publish holes as standalone parcels.
function boundaries(data) {
  const rings = data.features[0].geometry?.rings;
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length
  )
    return null;
  const polygons = [];
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -92.28468 ||
          p[0] > -91.90554 ||
          p[1] < 30.03698 ||
          p[1] > 30.38156,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null;
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
    if (area <= 0) return null;
    polygons.push(
      ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    );
  }
  return polygons;
}

// LCG's parcel view carries the assessor's location separately from correspondence fields.
const fields =
  'Assmt_Num,Parcel_Status,Property_Type,Property_Location,Property_Description,Subdivision,Land_Use_Desc,Bld_Type_Descr,Section_Township_Range,StatedArea,StatedAr_1,Tot_Assessed_Value,Tot_Exempt,Tot_Homestead,Tot_Taxable_Value,Value_Objects'.split(
    ',',
  );
const isPin = (id) => typeof id === 'string' && /^(?!0+$)[0-9]{7}$/.test(id);
function request(id) {
  return {
    url: 'https://services.arcgis.com/fOr4AY8t0ujnJsua/arcgis/rest/services/dbo_Parcels_with_CAMA_Data_View/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["Assmt_Num='" + id + "'"],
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
    a?.Assmt_Num === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}

function verify(ctx, archive) {
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const id =
    archive.request_identifier ?? /^Assmt_Num='([0-9]{7})'$/.exec(where)?.[1];
  if (
    !isPin(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  const req = request(id),
    data = evidence(ctx, 'parcels', req);
  if (!exact(data, id)) throw invalid;
  const { attributes: a, centroid: c } = data.features[0];
  if (
    a.Parcel_Status !== 'Active Account' ||
    !['Active Real Property', 'Adjudicated Real Property'].includes(
      a.Property_Type,
    )
  )
    throw invalid;
  if (
    [
      'Property_Location',
      'Property_Description',
      'Subdivision',
      'Land_Use_Desc',
      'Bld_Type_Descr',
      'Section_Township_Range',
    ].some((k) => a[k] !== null && typeof a[k] !== 'string')
  )
    throw invalid;
  if (
    !clean(a.Property_Location) ||
    /^\d+ BLK /.test(clean(a.Property_Location))
  )
    return { skip: 'NO_STREET_SITE' };
  const site = siteAddress(a.Property_Location);
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(c?.x) ||
    !Number.isFinite(c.y) ||
    c.x < -92.28468 ||
    c.x > -91.90554 ||
    c.y < 30.03698 ||
    c.y > 30.38156
  )
    throw invalid;
  const legal = a.Property_Description?.trim() || null;
  const plat =
    /^LOT ([0-9]+[A-Z]?) (?!.*\b(?:LOT|LOTS|AND|EXC)\b)(?![&0-9])(?:BLK ([0-9A-Z]+) )?/i.exec(
      legal ?? '',
    );
  // Multiple lots may still share a single explicit block.
  const block =
    /^LOTS? [0-9A-Z]+(?: (?:& |AND )?[0-9]+[A-Z]?)* BLK ([0-9A-Z]+) (?!.*\b(?:BLK|BLOCK)\b)/i.exec(
      legal ?? '',
    );
  const survey = /^S(\d+) T(\d+[NS]?) R(\d+[EW]?)$/.exec(
    clean(a.Section_Township_Range),
  );
  const location = {
    latitude: c.y,
    longitude: c.x,
    lot: plat?.[1] ?? null,
    block: block?.[1] ?? null,
    section: survey?.[1] ?? null,
    township: survey?.[2] ?? null,
    range: survey?.[3] ?? null,
  };
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    subdivision: a.Subdivision?.trim() || null,
  };
  if (/^RESIDENTIAL SINGLE FAMILY,?$/.test(clean(a.Land_Use_Desc))) {
    property.property_usage_type = 'Residential';
    if (/^SINGLE FAMILY RESIDENCE \(RES\) IM,/.test(clean(a.Bld_Type_Descr)))
      property.property_type = 'SingleFamily';
  }
  const file = {
    name: 'Lafayette Consolidated Government parcel and CAMA data ' + id,
    original_url: href(req),
  };

  const polygons = boundaries(data);
  if (!polygons) throw invalid;
  // Esri area unit 109402 is acres. Do not substitute polygon area.
  const acres = a.StatedArea;
  if (
    acres != null &&
    (!Number.isFinite(acres) || acres < 0 || a.StatedAr_1 !== 109402)
  )
    throw invalid;
  const sqft = acres * 43560;
  const lot = acres
    ? {
        lot_size_acre: acres,
        lot_area_sqft: Math.round(sqft),
        lot_type:
          sqft > 10890
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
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
      }
    : null;
  return { site, property, location, file, lot, polygons };
}
async function write(
  ctx,
  { site, property, location, file, lot, polygons },
  entity,
  link,
) {
  const trace = (k, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', k], { entity, field });
  trace('Assmt_Num', 'property', 'parcel_identifier');
  trace('Property_Type', 'property', 'property_type');
  if (property.property_type === 'SingleFamily')
    trace('Bld_Type_Descr', 'property', 'property_type');
  if (property.property_usage_type)
    trace('Land_Use_Desc', 'property', 'property_usage_type');
  if (property.subdivision) trace('Subdivision', 'property', 'subdivision');
  if (property.property_legal_description_text)
    trace(
      'Property_Description',
      'property',
      'property_legal_description_text',
    );
  for (const field of ['lot', 'block'])
    if (location[field]) trace('Property_Description', 'location', field);
  for (const field of ['section', 'township', 'range'])
    if (location[field]) trace('Section_Township_Range', 'location', field);
  for (const [k, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcels', ['features', 0, 'centroid', k], {
      entity: 'location',
      field,
    });
  for (const [field, v] of Object.entries(site))
    if (v && !['country_code', 'county_name', 'state_code'].includes(field))
      trace('Property_Location', 'normalized_address', field);
  await entity('property', property);
  for (const [rel, type, value] of [
    ['address', 'normalized_address', site],
    ['location', 'location', location],
    ['file', 'file', file],
  ])
    await link('property_has_' + rel, 'property', await entity(type, value));
  trace('Assmt_Num', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: property.parcel_identifier }),
  );
  for (const [i, polygon] of polygons.entries()) {
    const name = 'geometry_' + i;
    ctx.map('parcels', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    });
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', { polygon }, 'parcels', name),
    );
  }

  if (lot) {
    for (const field of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      trace('StatedArea', 'lot', field);
    await link('property_has_lot', 'property', await entity('lot', lot));
  }
}
