// City of Centerville, Greene parcels in the 750 ft buffer only.
const fields =
  'PARID ADRNO ADRADD ADRDIR ADRSTR ADRSUF ADDRESS_FU CLASS LAND_USE ACRES LEGAL1 LEGAL2 LEGAL3 YRBLT STYLE STORIES BASEMENT FINBSMTARE HEATING HEATFUEL APRLAND APRBLDG APRTOT ASDLAND ASDBLDG ASDTOT SALEDATE'.split(
    ' ',
  );
const valid = (id) => typeof id === 'string' && /^[A-Z][0-9]{17}$/.test(id);
function request(id) {
  return {
    url: 'https://services.arcgis.com/M5UrDFRz2ZRTplQC/arcgis/rest/services/GreeneParcels_Buffer/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: [`PARID='${id}'`],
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
    a?.PARID === id &&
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
    id = a?.PARID;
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
  if (
    ![
      'ADRNO',
      'ADRADD',
      'ADRDIR',
      'ADRSTR',
      'ADRSUF',
      'ADDRESS_FU',
      'CLASS',
      'LAND_USE',
      'LEGAL1',
      'LEGAL2',
      'LEGAL3',
    ].every((k) => a[k] == null || typeof a[k] === 'string')
  )
    return ctx.reject('INVALID_PARCEL_FIELDS');
  const [number, pre, name, suffix] = [
    a.ADRNO,
    a.ADRDIR,
    a.ADRSTR,
    a.ADRSUF,
  ].map(clean);
  if (!number || /^0+$/.test(number)) return ctx.skip('NO_NUMBERED_SITE');
  const address = site(number, pre, name, suffix);
  // ADRADD may identify another house number. Do not drop it or treat it as a unit.
  if (
    !address ||
    clean(a.ADRADD) ||
    clean(a.ADDRESS_FU) !==
      [number, pre, name, suffix].filter(Boolean).join(' ')
  )
    return ctx.reject('CONFLICTING_SITUS');
  const legal = [a.LEGAL1, a.LEGAL2, a.LEGAL3]
    .map(clean)
    .filter(Boolean)
    .join(' ');
  if (clean(a.LAND_USE) === '550' || /\b(CONDO\w*|UNIT|APT)\b/.test(legal))
    return ctx.skip('UNRESOLVED_UNIT');
  if (legal && !/\b(UNKNOWN|NONE|NULL|TBD|REDACTED)\b/.test(legal))
    property.property_legal_description_text = legal;
  const uses = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  };
  if (Object.hasOwn(uses, clean(a.CLASS)))
    property.property_usage_type = uses[clean(a.CLASS)];
  const title = 'City of Centerville Greene parcel buffer ' + id;
  const { centroid, geometry } = feature,
    rings = geometry?.rings;
  const inside = (x, y) =>
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x > -84.14 &&
    x < -84.07 &&
    y > 39.6 &&
    y < 39.69;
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
    )
  )
    return ctx.reject('INVALID_GEOMETRY');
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
  // This extract does not specify a roll year or a billing period.
  if (
    ['APRLAND', 'APRBLDG', 'APRTOT', 'ASDLAND', 'ASDBLDG', 'ASDTOT'].every(
      (k) => a[k] == null,
    )
  )
    return ctx.skip('NO_ASSESSMENT');
  if (
    !['APRLAND', 'APRBLDG', 'APRTOT', 'ASDLAND', 'ASDBLDG', 'ASDTOT'].every(
      (k) => Number.isSafeInteger(a[k]) && a[k] >= 0,
    ) ||
    a.ASDLAND + a.ASDBLDG !== a.ASDTOT ||
    a.APRLAND + a.APRBLDG !== a.APRTOT
  )
    return ctx.reject('INCONSISTENT_ASSESSMENT');
  if (!a.APRTOT && !a.ASDTOT) return ctx.skip('NO_POSITIVE_VALUATION');
  add(
    'tax',
    {
      tax_year: null,
      property_land_amount: a.ASDLAND,
      property_building_amount: a.ASDBLDG,
      property_assessed_value_amount: a.ASDTOT,
      property_market_value_amount: a.APRTOT,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    },
    'property_has_tax',
  );
  links.push(['tax_has_file', 'tax', 'file']);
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
  for (const [k, f] of [
    ['ADRNO', 'street_number'],
    ['ADRDIR', 'street_pre_directional_text'],
    ['ADRSTR', 'street_name'],
    ['ADRSUF', 'street_suffix_type'],
  ])
    trace(k, 'normalized_address', f);
  for (const key of ['LEGAL1', 'LEGAL2', 'LEGAL3'])
    if (clean(a[key]))
      trace(key, 'property', 'property_legal_description_text');
  trace('CLASS', 'property', 'property_usage_type');
  trace('PARID', 'property', 'parcel_identifier');
  for (const [key, field] of [
    ['ASDLAND', 'property_land_amount'],
    ['ASDBLDG', 'property_building_amount'],
    ['ASDTOT', 'property_assessed_value_amount'],
    ['APRTOT', 'property_market_value_amount'],
  ])
    trace(key, 'tax', field);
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
