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
function address(number, pre, name, type, post, unit, city, zip, state) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => placeholder.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:IN |US |INDIANA )?(?:HWY|HIGHWAY|ROUTE|RT|RTE) \d+[A-Z]?$/.test(
        name,
      )) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalid;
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
      /^(?:IN |US |INDIANA )?(?:HWY|HIGHWAY|ROUTE|RT|RTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(street, csz) {
  if (typeof street !== 'string' || /[\r\n]/.test(street.trim())) throw invalid;
  const place =
    csz == null
      ? null
      : /^([A-Z][A-Z '-]+),? IN (\d{5}(?:-\d{4})?)$/.exec(clean(csz));
  if (
    csz != null &&
    (!place || typeof csz !== 'string' || /^0{5}/.test(place[2]))
  )
    throw invalid;
  const marker =
    /(?:^| )(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const line = clean(street),
    unit = marker.exec(line)?.[1] || '';
  if (
    /^\d+-\d+$|^[A-Z]-[A-Z]$/.test(unit) ||
    /\b(?:RD|ST|DR|LN|CT|AVE|BLVD) +\d/.test(line)
  )
    throw invalid;
  if (/\b(?:HIGHWAY|HWY|ROUTE|RT|RTE) #/.test(line)) throw invalid;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : '';
  const post =
    words.length > 2 && direction.test(words.at(-1)) ? words.pop() : '';
  const type = words.length > 1 && suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit,
      place?.[1] || '',
      place?.[2] || '',
      'IN',
    ),
    county_name: 'St. Joseph',
  };
}
function traceAddress(ctx, source, street, site) {
  for (const field of [
    'street_name',
    'street_number',
    'street_suffix_type',
    'unit_identifier',
    'street_pre_directional_text',
    'street_post_directional_text',
    'route_number',
  ])
    if (site[field])
      ctx.map(source, ['features', 0, 'attributes', street], {
        entity: 'normalized_address',
        field,
      });
  if (site.city_name)
    for (const field of [
      'city_name',
      'state_code',
      'postal_code',
      'plus_four_postal_code',
    ])
      if (site[field])
        ctx.map(
          source,
          [
            'features',
            0,
            'attributes',
            field === 'city_name'
              ? 'PROP_CITY'
              : field === 'state_code'
                ? 'PROP_STATE'
                : 'PROP_ZIP',
          ],
          {
            entity: 'normalized_address',
            field,
          },
        );
}
function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    Object.keys(actual).length === 3 &&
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
const localPin = (id) =>
  typeof id === 'string' && /^\d{3}-\d{4}-\d{4,6}$/.test(id);
const stateId = (id) =>
  typeof id === 'string' &&
  /^71-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id);
const layers = {
  parcels: [
    'Parcel_Civic/FeatureServer/0',
    'PARCELSTAT',
    'PARCELSTAT,PARCELID,PROP_ADDR,PROP_CITY,PROP_STATE,PROP_ZIP,POINT_X,POINT_Y,LEGALDESCR,CLASSCODE,YEAR_BUILT,ACREAGE,PTaxPayYr,PastTNetTa,TaxPayYr,TnetTax',
  ],
};

function request(name, id) {
  const [path, key, fields] = layers[name];
  return {
    url:
      'https://services.arcgis.com/OjftlhRHkAABcyiF/arcgis/rest/services/' +
      path +
      '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (
    !stateId(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features)
  )
    return false;
  const [, key, fields] = layers[name];
  if (data.features.length !== 1) return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.[key] === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join() &&
      localPin(a.PARCELID)
    );
  });
}

function parcelRecord(ctx, id) {
  if (
    !stateId(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  const req = request('parcels', id),
    data = evidence(ctx, 'parcels', req);
  if (!exact('parcels', data, id)) throw invalid;
  const a = data.features[0].attributes;
  if (a.PROP_ADDR === null || a.PROP_ADDR === '') return { skip: 'NO_SITUS' };
  if (
    typeof a.PROP_CITY !== 'string' ||
    !/^[A-Za-z][A-Za-z '-]+$/.test(a.PROP_CITY) ||
    a.PROP_STATE !== 'IN' ||
    typeof a.PROP_ZIP !== 'string' ||
    !/^46[56]\d\d(?:-\d{4})?$/.test(a.PROP_ZIP)
  )
    throw invalid;
  const site = siteAddress(
    a.PROP_ADDR,
    [a.PROP_CITY, a.PROP_STATE, a.PROP_ZIP].join(' '),
  );
  if (site.plus_four_postal_code === '0000') site.plus_four_postal_code = null;
  const latitude = a.POINT_Y,
    longitude = a.POINT_X;
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 41.43279 ||
    latitude > 41.7607 ||
    longitude < -86.52669 ||
    longitude > -86.05944
  )
    throw invalid;
  const location = {
    latitude,
    longitude,
    township: null,
    range: null,
    section: null,
    block: null,
  };
  if (a.LEGALDESCR !== null && typeof a.LEGALDESCR !== 'string') throw invalid;
  const property = {
    parcel_identifier: id,
    property_legal_description_text: a.LEGALDESCR?.trim() || null,
    property_type: 'LandParcel',
  };
  // Indiana DLGF residential codes. Preserve other parcels without assuming a structure.
  if (typeof a.CLASSCODE !== 'string' || !/^\d{3}$/.test(a.CLASSCODE))
    throw invalid;
  if (/^5[0-3][0-5]$/.test(a.CLASSCODE)) {
    property.property_usage_type = 'Residential';
    if (a.CLASSCODE[1] === '0') property.build_status = 'VacantLand';
    else {
      property.number_of_units = Number(a.CLASSCODE[1]);
      property.property_type =
        property.number_of_units === 1 ? 'SingleFamily' : 'MultipleFamily';
    }
  } else if (a.CLASSCODE === '550') {
    if (!site.unit_identifier) throw invalid;
    property.property_type = 'Condominium';
    property.property_usage_type = 'Residential';
  }
  if (a.YEAR_BUILT !== null && typeof a.YEAR_BUILT !== 'string') throw invalid;
  const year = a.YEAR_BUILT?.trim();
  if (year && !/^0+$/.test(year)) {
    if (
      !/^[12]\d{3}$/.test(year) ||
      Number(year) > new Date().getUTCFullYear() ||
      property.build_status === 'VacantLand'
    )
      throw invalid;
    property.property_structure_built_year = Number(year);
  }
  const file = {
    name: 'St. Joseph County civic parcel ' + id,
    original_url: href(req),
  };
  return { data, a, site, location, property, file };
}
async function writeParcel(
  ctx,
  { site, location, property, file },
  entity,
  link,
) {
  traceAddress(ctx, 'parcels', 'PROP_ADDR', site);
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  trace('PARCELSTAT', 'property', 'parcel_identifier');
  for (const [field, key] of Object.entries({
    property_structure_built_year: 'YEAR_BUILT',
    property_legal_description_text: 'LEGALDESCR',
    property_usage_type: 'CLASSCODE',
    property_type: 'CLASSCODE',
    number_of_units: 'CLASSCODE',
    build_status: 'CLASSCODE',
  }))
    if (property[field] != null) trace(key, 'property', field);
  trace('POINT_X', 'location', 'longitude');
  trace('POINT_Y', 'location', 'latitude');
  await entity('property', property);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );
  await link(
    'property_has_location',
    'property',
    await entity('location', location),
  );
  await link('property_has_file', 'property', await entity('file', file));
}
// ArcGIS outer rings are clockwise. Do not publish holes as standalone parcels.
function boundaries(data) {
  const rings = data.features[0].geometry?.rings;
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    (data.spatialReference.latestWkid ?? 4326) !== 4326 ||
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
          p[0] < -86.52669 ||
          p[0] > -86.05944 ||
          p[1] < 41.43279 ||
          p[1] > 41.7607,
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
async function writeBoundary(ctx, { a, polygons, size }, entity, link) {
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  trace('PARCELSTAT', 'parcel', 'parcel_identifier');
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.PARCELSTAT }),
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
  if (size != null) {
    for (const field of ['lot_type', 'lot_size_acre', 'lot_area_sqft'])
      trace('ACREAGE', 'lot', field);
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_size_acre: size,
        lot_area_sqft: Math.round(size * 43560),
        lot_type:
          size > 0.25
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
      }),
    );
  }
}

function verify(ctx, archive) {
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const record = parcelRecord(
    ctx,
    archive.request_identifier ?? /^PARCELSTAT='([0-9.-]+)'$/.exec(where)?.[1],
  );
  if (record.skip) return record;

  record.polygons = boundaries(record.data);
  if (!record.polygons) throw invalid;
  const size = record.a.ACREAGE;
  if (
    size !== null &&
    (!Number.isFinite(size) ||
      size < 0 ||
      !Number.isSafeInteger(Math.round(size * 43560)))
  )
    throw invalid;
  if (size > 0 && Math.round(size * 43560) > 0) record.size = size;
  return record;
}
async function write(ctx, record, entity, link) {
  await writeParcel(ctx, record, entity, link);
  await writeBoundary(ctx, record, entity, link);
}
