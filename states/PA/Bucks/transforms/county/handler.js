// Bucks County GIS. Noncommercial use only. No resale.
// https://dataportal-bucksgis.opendata.arcgis.com/
const layers = {
  parcels: [
    'Parcels',
    'PARCEL_NUM',
    'PARCEL_NUM,ADDRESS,MUNICIPALITY,DEED_AREA,LAND_USE_CODE,LAND_VALUE,BUILDING_VALUE,TOTAL_VALUE',
  ],
  sites: [
    'Site_Address_Points',
    'ParcelID',
    'ParcelID,Country,State,County,Full_Addr,Add_Number,AddNum_Pre,AddNum_Suf,St_PreMod,St_PreDir,St_PreTyp,St_PreSep,St_Name,St_PosTyp,St_PosDir,St_PosMod,Unit,Building,Floor,Room,Seat,Addtl_Loc,Post_Comm,Post_Code,Post_Code4,Inc_Muni,Long,Lat,Effective,Expire',
  ],
};
function valid(id) {
  return (
    typeof id === 'string' &&
    /^(?!00-000-000$)\d{2}-\d{3}[A-Z]?-[0-9]{3}[A-Z0-9.-]{0,18}$/.test(id) &&
    !/[-.]$|[-.]{2}/.test(id)
  );
}
function request(name, id) {
  const [layer, key, fields] = layers[name];
  return {
    url:
      'https://services3.arcgis.com/SP47Tddf7RK32lBU/arcgis/rest/services/Bucks_County_' +
      layer +
      '/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  const [, key, fields] = layers[name];
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join()
  );
}
function matches(actual, expected) {
  const q = actual?.multiValueQueryString,
    ref = expected.multiValueQueryString;
  return (
    actual?.url === expected.url &&
    actual.method === 'GET' &&
    Object.keys(actual).length === 3 &&
    q &&
    Object.keys(q).length === Object.keys(ref).length &&
    Object.keys(ref).every(
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === ref[k][0],
    )
  );
}
const clean = (s) =>
  typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '';
function agrees(p, s) {
  return (
    p.PARCEL_NUM === s.ParcelID &&
    !!clean(p.ADDRESS) &&
    clean(p.ADDRESS) === clean(s.Full_Addr) &&
    !!clean(p.MUNICIPALITY) &&
    clean(p.MUNICIPALITY) === clean(s.Inc_Muni)
  );
}
const invalid = Symbol('invalid'),
  transient = Symbol('transient');
const suffixes = {
  ALLEY: 'Aly',
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  COVE: 'Cv',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  HILL: 'Hl',
  LANE: 'Ln',
  LOOP: 'Loop',
  PARKWAY: 'Pkwy',
  PIKE: 'Pike',
  PLACE: 'Pl',
  ROAD: 'Rd',
  RUN: 'Run',
  SQUARE: 'Sq',
  STREET: 'St',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  WAY: 'Way',
};
const directions = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
};
function direction(v) {
  if (!clean(v)) return null;
  const d = clean(v);
  if (Object.values(directions).includes(d)) return d;
  if (!Object.hasOwn(directions, d)) throw invalid;
  return directions[d];
}
function address(s) {
  const number = clean(s.Add_Number),
    name = clean(s.St_Name),
    city = clean(s.Post_Comm),
    zip = clean(s.Post_Code),
    plus = clean(s.Post_Code4),
    unit = clean(s.Unit),
    type = clean(s.St_PosTyp);
  const pre = direction(s.St_PreDir),
    post = direction(s.St_PosDir);
  const unsupported = [
    'AddNum_Pre',
    'AddNum_Suf',
    'St_PreMod',
    'St_PreTyp',
    'St_PreSep',
    'St_PosMod',
    'Building',
    'Floor',
    'Room',
    'Seat',
    'Addtl_Loc',
  ];
  if (
    Object.entries(s).some(
      ([k, v]) =>
        !['Effective', 'Expire', 'Long', 'Lat'].includes(k) &&
        v !== null &&
        typeof v !== 'string',
    ) ||
    unsupported.some((k) => clean(s[k])) ||
    s.Country !== 'US' ||
    s.State !== 'PA' ||
    !/^Bucks( County)?$/.test(s.County) ||
    !clean(s.Inc_Muni).match(/^[A-Z][A-Z '-]+$/) ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !Object.hasOwn(suffixes, type) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    /\b(?:PO BOX|P O BOX|APT|UNIT|LOT|SUITE|STE|BLDG|BLOCK|PARCEL|NO NAME|NO SITE|NO ADDRESS|NO STREET)\b/.test(
      name.replaceAll('.', ''),
    ) ||
    [name, city, unit, clean(s.Inc_Muni)].some((v) =>
      /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|VACANT|REDACTED|NONE|NULL|NA|N A|UNK|TBD|TBA|TEST|PENDING|VARIOUS|X+)\b/.test(
        v.replaceAll('.', ''),
      ),
    ) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^1[89]\d{3}$/.test(zip) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (unit &&
      (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) ||
        /^(?:0+|APT|UNIT|STE|BLDG)$/.test(unit)))
  )
    throw invalid;
  // Do not drop unit or directional evidence from either street line.
  const street = [number, pre, name, suffixes[type].toUpperCase(), post]
    .filter(Boolean)
    .join(' ');
  const forms = unit
    ? [' UNIT ', ' APT ', ' #', ' '].map((mark) => street + mark + unit)
    : [street];
  if (!forms.includes(clean(s.Full_Addr))) throw invalid;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffixes[type],
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    municipality_name: clean(s.Inc_Muni),
    county_name: s.County.replace(/ County$/, ''),
    state_code: s.State,
    country_code: s.Country,
  };
}
function verify(ctx, a) {
  const id = a.request_identifier,
    m = a.assembly;
  if (
    !valid(id) ||
    m?.dataset !== 'assessment' ||
    m.assembler !== 'by_parcel' ||
    m.record_key !== id ||
    ctx.input.parcel?.parcel_identifier !== id ||
    !Array.isArray(m.sources) ||
    m.sources.length !== 2
  )
    throw invalid;
  const rows = {};
  for (const c of a.captures) {
    const r = request(c.name, id),
      source = m.sources.find((x) => x?.source_id === c.name),
      p = c.provenance;
    if (
      !source ||
      p?.kind !== 'capture' ||
      p.original_path !== 'captures/' + c.name + '.json' ||
      p.original_content_type !== 'application/json' ||
      p.source_id !== c.name ||
      p.original_name !== c.name ||
      p.input_key !== source.key ||
      !source.key ||
      !/^[a-f0-9]{64}$/.test(source.sha256) ||
      p.input_sha256 !== source.sha256 ||
      !matches(c.request, r) ||
      !matches(p.original_request, r)
    )
      throw invalid;
    const text = ctx.readCaptureBytes(c.name).toString();
    let d;
    try {
      d = JSON.parse(text);
    } catch {
      throw invalid;
    }
    if ([429, 502, 503, 504].includes(d?.error?.code)) throw transient;
    if (
      !exact(c.name, d, id) ||
      !Array.isArray(d.fields) ||
      d.fields.map((f) => f?.name).join() !== layers[c.name][2]
    )
      throw invalid;
    rows[c.name] = d.features[0].attributes;
  }
  const { parcels: p, sites: s } = rows;
  if (
    !agrees(p, s) ||
    !Number.isFinite(s.Long) ||
    !Number.isFinite(s.Lat) ||
    s.Long < -75.61 ||
    s.Long > -74.6 ||
    s.Lat < 40 ||
    s.Lat > 40.65
  )
    throw invalid;
  const now = Date.now();
  if (
    (s.Effective !== null &&
      (!Number.isSafeInteger(s.Effective) || s.Effective > now)) ||
    (s.Expire !== null && (!Number.isSafeInteger(s.Expire) || s.Expire <= now))
  )
    throw invalid;
  const site = address(s);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  // Residential classes on page 1 of the Board's 2026 land use report.
  if (
    typeof p.LAND_USE_CODE === 'string' &&
    /^10(?:0[1-9]|1\d|2[0-7])$/.test(p.LAND_USE_CODE)
  )
    property.property_usage_type = 'Residential';
  const location = {
    longitude: s.Long,
    latitude: s.Lat,
    block: null,
    lot: null,
    range: null,
    section: null,
    township: null,
  };
  let detail = null;
  if (p.DEED_AREA != null && typeof p.DEED_AREA !== 'string') throw invalid;
  const match = /^(\d+(?:\.\d+)?) (SQFT|AC|ACRES?)$/.exec(clean(p.DEED_AREA));
  if (match) {
    const size = Number(match[1]),
      sqft = match[2] === 'SQFT';
    if (!Number.isFinite(size) || size < 0 || size > Number.MAX_SAFE_INTEGER)
      throw invalid;
    if (size > 0 && (!sqft || Number.isSafeInteger(size)))
      detail = {
        lot_area_sqft: sqft ? size : null,
        ...(sqft ? {} : { lot_size_acre: size }),
        lot_type:
          size > (sqft ? 10890 : 0.25)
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
      };
  }

  return { site, property, location, detail };
}
export async function handler(ctx) {
  const a = ctx.input?.captures;
  if (!Array.isArray(a?.captures)) return ctx.block('UNSUPPORTED_ARCHIVE');
  if (
    a.captures.length !== 2 ||
    a.captures
      .map((c) => c?.name)
      .sort()
      .join() !== 'parcels,sites'
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (a.captures.some((c) => !ctx.input.capture_documents?.[c.name]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  let result;
  try {
    result = verify(ctx, a);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_GIS_EVIDENCE');
    if (e === transient) return ctx.retry('GIS_TEMPORARY');
    throw e;
  }

  const { site, property, location, detail } = result;
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const requestName = (n) => 'source_http_request_' + n;
  for (const c of a.captures) {
    await ctx.writeJson(requestName(c.name), c.request);
    await link(
      'source_http_request_has_source_document',
      requestName(c.name),
      ctx.input.capture_documents[c.name],
    );
  }
  async function entity(type, value, src) {
    await ctx.writeJson(type, value);
    await link(type + '_has_source_http_request', type, requestName(src));
    if (type !== 'property')
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        type,
      );
  }
  const trace = (src, key, entity, field) =>
    ctx.map(src, ['features', 0, 'attributes', key], { entity, field });
  trace('parcels', 'PARCEL_NUM', 'property', 'parcel_identifier');
  if (property.property_usage_type)
    trace('parcels', 'LAND_USE_CODE', 'property', 'property_usage_type');
  await entity('property', property, 'parcels');
  const fields = {
    street_number: 'Add_Number',
    street_name: 'St_Name',
    street_suffix_type: 'St_PosTyp',
    street_pre_directional_text: 'St_PreDir',
    street_post_directional_text: 'St_PosDir',
    unit_identifier: 'Unit',
    city_name: 'Post_Comm',
    postal_code: 'Post_Code',
    plus_four_postal_code: 'Post_Code4',
    municipality_name: 'Inc_Muni',
    county_name: 'County',
    state_code: 'State',
    country_code: 'Country',
  };
  for (const [key, field] of Object.entries(fields))
    if (site[key] !== null) trace('sites', field, 'normalized_address', key);
  await entity('normalized_address', site, 'sites');
  trace('sites', 'Long', 'location', 'longitude');
  trace('sites', 'Lat', 'location', 'latitude');
  await entity('location', location, 'sites');
  const req = request('parcels', property.parcel_identifier);
  const query = Object.entries(req.multiValueQueryString)
    .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
    .join('&');
  await entity(
    'file',
    {
      name: 'Bucks County GIS parcels (noncommercial, no resale)',
      original_url: req.url + '?' + query,
      file_format: null,
    },
    'parcels',
  );
  trace('parcels', 'PARCEL_NUM', 'parcel', 'parcel_identifier');
  await entity(
    'parcel',
    { parcel_identifier: property.parcel_identifier },
    'parcels',
  );
  if (detail) {
    trace('parcels', 'DEED_AREA', 'lot', 'lot_type');
    trace(
      'parcels',
      'DEED_AREA',
      'lot',
      detail.lot_area_sqft === null ? 'lot_size_acre' : 'lot_area_sqft',
    );
    await entity('lot', detail, 'parcels');
  }
}
