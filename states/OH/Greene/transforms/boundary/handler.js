// Ohio Statewide Parcels Public View.
const fields =
  'County LocalParcelID StateParcelID StateLUC SitusAddressAll CurrentTo CAMADataSite Shape__Area'.split(
    ' ',
  );
const valid = (id) => typeof id === 'string' && /^[A-Z][0-9]{17}$/.test(id);
function request(id) {
  return {
    url: 'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: [`County='Greene' AND LocalParcelID='${id}'`],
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
    a?.LocalParcelID === id &&
    a.County === 'Greene' &&
    a.StateParcelID === '39057-' + id &&
    (!a.CAMADataSite ||
      a.CAMADataSite ===
        'https://gis.greenecountyohio.gov/GIMS/?Parid=' +
          id +
          '&slayer=0&exprnum=0') &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
const clean = (s) =>
  typeof s === 'string' ? s.trim().toUpperCase().replace(/ +/g, ' ') : '';
const direction = /^(N|NE|E|SE|S|SW|W|NW)$/;
const suffixes =
  'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Trce Xing'.split(
    ' ',
  );
function site(number, pre, name, suffix, post = '', unit = '') {
  const type = suffixes.find((t) => t.toUpperCase() === suffix);
  if (
    !type ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(UNKNOWN|TBD|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|PENDING|VACANT|ADDRESS|UNDEFINED|TEST|MISSING|REDACTED|NONAME|MULTIPLE|NO NAME|NO STREET|VARIOUS|LOT|APT|UNIT|BLDG|SUITE|STE|BOX|OR|AND|X+)\b/.test(
      name,
    ) ||
    name
      .split(' ')
      .some(
        (w, i) =>
          direction.test(w) ||
          /^\d+$/.test(w) ||
          (i > 0 && suffixes.some((t) => t.toUpperCase() === w)),
      ) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        /^(0+|UNKNOWN|NONE|TBD|NA|NULL|UNIT|APT)$/.test(unit)))
  )
    return null;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: type,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Greene',
    state_code: 'OH',
    country_code: 'US',
  };
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0])
            .replaceAll("'", '%27')
            .replaceAll('%20', '+'),
      )
      .join('&')
  );
}
function matches(req, id) {
  const expected = request(id),
    q = req?.multiValueQueryString,
    entries = Object.entries(expected.multiValueQueryString);
  return (
    req?.method === 'GET' &&
    req.url === expected.url &&
    req.body == null &&
    req.headers == null &&
    req.json == null &&
    q &&
    Object.keys(q).length === entries.length &&
    entries.every(
      ([k, [v]]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v,
    )
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    captures = archive?.captures;
  if (
    !Array.isArray(captures) ||
    captures.length !== 1 ||
    captures[0]?.name !== 'parcel'
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.parcel)
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  const req = captures[0].request;
  let data;
  try {
    data = JSON.parse(await ctx.readCapture('parcel'));
  } catch {
    return ctx.reject('MALFORMED_CAPTURE');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('SERVICE_UNAVAILABLE');
  const feature = data?.features?.[0],
    a = feature?.attributes,
    id = a?.LocalParcelID;
  if (!valid(id) || !exact(data, id))
    return ctx.reject('INVALID_PARCEL_RESPONSE');
  if (
    !matches(req, id) ||
    archive.sourceUrl !== href(request(id)) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const entities = { property };
  const links = [];
  function add(type, value, relationship, from = 'property') {
    entities[type] = value;
    links.push([relationship, from, type]);
  }
  const line = clean(a.SitusAddressAll);
  if (!line || /^0+\b/.test(line)) return ctx.skip('NO_NUMBERED_SITE');
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/.exec(line);
  const words = (unit ? line.slice(0, unit.index) : line).split(' ');
  const number = words.shift();
  const post = direction.test(words.at(-1)) ? words.pop() : '';
  const suffix = words.pop(),
    pre = direction.test(words[0]) ? words.shift() : '';
  const address = site(number, pre, words.join(' '), suffix, post, unit?.[1]);
  const use = clean(a.StateLUC),
    condo = /^550:|\bCONDO/.test(use);
  if (!address || (condo && !unit)) return ctx.reject('AMBIGUOUS_SITUS');
  const category = /^\d{3}: (RES|COM|IND|AGR)-/.exec(use)?.[1];
  if (category)
    property.property_usage_type = {
      RES: 'Residential',
      COM: 'Commercial',
      IND: 'Industrial',
      AGR: 'Agricultural',
    }[category];
  if (use === '510: RES-SINGLE FAMILY') property.number_of_units = 1;
  if (use === '500: RES-VACANT LAND') property.build_status = 'VacantLand';
  const title = 'Ohio OGRIP parcel ' + a.StateParcelID;
  const { centroid, geometry } = feature,
    rings = geometry?.rings;
  const inside = (x, y) =>
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x > -84.2 &&
    x < -83.6 &&
    y > 39.5 &&
    y < 39.95;
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !inside(centroid?.x, centroid?.y) ||
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (r) =>
        !Array.isArray(r) ||
        r.length < 4 ||
        r.some((p) => !Array.isArray(p) || p.length !== 2 || !inside(...p)) ||
        r[0].join() !== r.at(-1).join(),
    ) ||
    data.geometryProperties?.units !== 'esriFeet' ||
    !Number.isFinite(a.Shape__Area) ||
    a.Shape__Area <= 0
  )
    return ctx.reject('INVALID_GEOMETRY');
  add('parcel', { parcel_identifier: id }, 'property_has_parcel');
  add(
    'location',
    {
      longitude: centroid.x,
      latitude: centroid.y,
      township: null,
      range: null,
      section: null,
      block: null,
    },
    'property_has_location',
  );
  // A single polygon cannot express multipart shapes or holes.
  if (rings.length === 1)
    add(
      'geometry',
      {
        polygon: rings[0].map(([longitude, latitude]) => ({
          longitude,
          latitude,
        })),
      },
      'parcel_has_geometry',
      'parcel',
    );
  // Native Ohio South (EPSG:3735) shape area in square feet, not deed acreage.
  const area = condo ? 0 : a.Shape__Area;
  if (area >= 1)
    add(
      'lot',
      {
        lot_area_sqft: Math.round(area),
        lot_type:
          area > 10890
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
      },
      'property_has_lot',
    );
  add('normalized_address', address, 'property_has_address');
  add(
    'file',
    { name: title, original_url: href(request(id)) },
    'property_has_file',
  );
  // Record the paths of the source facts only after all evidence checks pass.
  function trace(key, entity, field) {
    if (entities[entity]?.[field] != null && a[key] != null)
      ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  }
  for (const [axis, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', axis], {
      entity: 'location',
      field,
    });
  for (const key of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
  ])
    trace('SitusAddressAll', 'normalized_address', key);
  trace('County', 'normalized_address', 'county_name');
  for (const field of [
    'property_usage_type',
    'build_status',
    'number_of_units',
  ])
    trace('StateLUC', 'property', field);
  trace('LocalParcelID', 'property', 'parcel_identifier');
  if (entities.geometry)
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], {
      entity: 'geometry',
      field: 'polygon',
    });
  for (const field of ['lot_area_sqft', 'lot_type'])
    trace('Shape__Area', 'lot', field);
  trace('LocalParcelID', 'parcel', 'parcel_identifier');
  async function link(type, from, to) {
    await ctx.writeRelationship({
      type,
      from,
      to,
      name: 'rel_' + from + '_' + to,
    });
  }
  const source = 'source_http_request';
  await ctx.writeJson(source, req);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents.parcel,
  );
  for (const [type, value] of Object.entries(entities)) {
    await ctx.writeJson(type, value);
    await link(type + '_has_source_http_request', type, source);
  }
  for (const args of links) await link(...args);
}
