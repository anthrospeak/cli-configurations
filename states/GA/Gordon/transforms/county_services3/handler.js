// Both records are addressed directly by the same padded county PIN.
// Do not spatially assign a nearby point or choose among multiple addresses.
const base =
  'https://services3.arcgis.com/VVvJP2fdheq4kcpy/arcgis/rest/services/OpenGov/FeatureServer/';
const sources = { parcel: [3, 'PIN'], site: [1, 'CNTY_PIN'] };
// Project the two public records at the server, excluding GIS edit tracking.
const fields = {
  parcel: 'OBJECTID,PIN,Calc_Acres,DIGCLASS,City,Shape__Area,Shape__Length',
  site: [
    'OBJECTID,X,Y,COMMUNITY,STREET,HOUSE_NO,EXTENSION,ADDRESS,LANDMARK',
    'REALKEY,CNTY_PIN,OWN_TYPE,Parcel_Num,City_St_Zip,CITY_CD,Alias1,Alias2',
    'Pre_Type,PREFIX,Quadrant,Type,NAME,City,State,Zip',
  ].join(','),
};
const valid = (id) =>
  typeof id === 'string' &&
  /^[A-Z0-9]{3,6} +[A-Z0-9]{3,9}$/.test(id) &&
  !/^0+ 0+$/.test(id.replace(/ +/g, ' '));
function request(name, id) {
  const [layer, field] = sources[name];
  return {
    url: base + layer + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [field + "='" + id + "'"],
      outFields: [fields[name]],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  };
}
function extract(data, name, id) {
  const f = data.features?.[0],
    a = f?.attributes,
    expected = fields[name].split(',');
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    !f.geometry ||
    a?.[sources[name][1]]?.trim() !== id ||
    Object.keys(a).length !== expected.length ||
    !expected.every((key) => Object.hasOwn(a, key)) ||
    !Array.isArray(data.fields) ||
    data.fields.some(({ name }) => !expected.includes(name)) ||
    !Number.isSafeInteger(a.OBJECTID)
  )
    throw invalidSourceRecord;
  return f;
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
function siteAddress(a, id) {
  const number = String(a.HOUSE_NO) + clean(a.EXTENSION);
  const pre = clean(a.PREFIX),
    name = clean(a.STREET),
    suffix = clean(a.Type),
    post = clean(a.Quadrant);
  const locality = /^([A-Z '-]+) GA (\d{5})$/.exec(clean(a.City_St_Zip));
  const city = locality?.[1] || clean(a.City),
    zip = locality?.[2] || clean(a.Zip);
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)?$/;
  // The postal line and COMMUNITY spell Sugar Valley correctly. The ancillary City field spells it Suger Valley.
  const cityTypo =
    city === 'SUGAR VALLEY' &&
    clean(a.COMMUNITY) === city &&
    clean(a.City) === 'SUGER VALLEY' &&
    zip === '30746';
  if (
    clean(a.Parcel_Num) !== id.replace(/ +/, '-') ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !dir.test(pre) ||
    !dir.test(post) ||
    clean(a.Pre_Type) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    !/^(RD|ST|DR|LN|AVE|CIR|CT|BLVD|HWY|TRL|WAY|PL|TER|PKWY|LOOP|TRCE|RUN|PASS|CV|PT|SQ|WALK|PATH|RDG|XING)$/.test(
      suffix,
    ) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|MISSING|NOT ASSIGNED|NO NAME|UNDEFINED|TBD|NULL|NONE|TEST|VACANT|MULTIPLE|VARIOUS|ADDRESS|PO BOX|UNIT|APT|SUITE|LOT|BLDG|UNK|NA|X+)\b/.test(
      name + ' ' + city,
    ) ||
    clean(a.ADDRESS) !==
      [number, pre, name, suffix, post].filter(Boolean).join(' ') ||
    (clean(a.City_St_Zip) && !locality) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^30[17]\d\d$/.test(zip) ||
    (!locality && clean(a.State) !== 'GA') ||
    (clean(a.State) && clean(a.State) !== 'GA') ||
    (clean(a.City) && clean(a.City) !== city && !cityTypo) ||
    (clean(a.Zip) && clean(a.Zip) !== zip)
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: null,
    route_number: null,
    city_name: city,
    state_code: 'GA',
    county_name: 'Gordon',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: null,
  };
}
function point(longitude, latitude) {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 34.37 ||
    latitude > 34.63 ||
    longitude < -85.16 ||
    longitude > -84.54
  )
    throw invalidSourceRecord;
  return { latitude, longitude };
}
async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures;
  const id = /^PIN='([^']+)'$/.exec(
    caps.find((c) => c.name === 'parcel')?.request.multiValueQueryString
      ?.where?.[0],
  )?.[1];
  if (caps.length !== 2 || !valid(id)) throw invalidSourceRecord;
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const write = async (type, key, data, ...names) => {
    await ctx.writeJson(key, data);
    for (const n of names)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + n,
      );
  };
  const records = {};
  for (const name of Object.keys(sources)) {
    const req = caps.find((c) => c.name === name)?.request,
      expected = request(name, id),
      q = req?.multiValueQueryString;
    if (
      req?.url !== expected.url ||
      req.method !== 'GET' ||
      req.body != null ||
      Object.keys(q).length !==
        Object.keys(expected.multiValueQueryString).length ||
      Object.entries(expected.multiValueQueryString).some(
        ([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v),
      )
    )
      throw Error('Unexpected GIS request');
    records[name] = extract(
      JSON.parse(ctx.readCaptureBytes(name).toString()),
      name,
      id,
    );
    const key = 'source_http_request_' + name;
    await ctx.writeJson(key, req);
    await link(
      'source_http_request_has_source_document',
      key,
      ctx.input.capture_documents[name],
    );
    const original_url =
      req.url +
      '?' +
      Object.entries(q)
        .map(
          ([k, v]) =>
            k +
            '=' +
            encodeURIComponent(v[0]).replace('*', '%2A').replace(/'/g, '%27'),
        )
        .join('&');
    await write(
      'file',
      'file_' + name,
      {
        name: 'Gordon County GIS ' + name + ' ' + id,
        original_url,
        file_format: null,
      },
      name,
    );
  }
  const { parcel, site } = records,
    a = site.attributes;
  const addr = siteAddress(a, id);
  const coords = point(site.geometry.x, site.geometry.y);
  const type =
    {
      'SINGLE FAMILY HOME': 'SingleFamily',
      'MOBILE HOME': 'MobileHome',
      DUPLEX: 'Duplex',
      TOWNHOUSE: 'Townhouse',
      APARTMENT: 'Apartment',
    }[clean(a.LANDMARK)] || 'LandParcel';
  const use = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    AGRICULTURAL: 'Agricultural',
    INDUSTRIAL: 'Industrial',
  }[clean(a.OWN_TYPE)];
  const subdivision = /^([A-Z '-]+) - LOT (\d+[A-Z]?)$/.exec(clean(a.NAME));
  await write(
    'property',
    'property',
    {
      parcel_identifier: id,
      property_type: type,
      property_legal_description_text: null,
      ...(use && { property_usage_type: use }),
      ...(subdivision && { subdivision: subdivision[1] }),
    },
    'parcel',
    'site',
  );
  for (const name of Object.keys(sources))
    await link('property_has_file', 'property', 'file_' + name);
  await write('parcel', 'parcel', { parcel_identifier: id }, 'parcel');
  await link('property_has_parcel', 'property', 'parcel');
  await write('normalized_address', 'normalized_address', addr, 'site');
  await link('property_has_address', 'property', 'normalized_address');
  await write(
    'location',
    'location',
    {
      ...coords,
      township: null,
      range: null,
      section: null,
      block: null,
      lot: subdivision?.[2] ?? null,
    },
    'site',
  );
  await link('property_has_location', 'property', 'location');
  await write('geometry', 'geometry_site', coords, 'site');
  await link(
    'normalized_address_has_geometry',
    'normalized_address',
    'geometry_site',
  );
  const acres = parcel.attributes.Calc_Acres;
  if (!Number.isFinite(acres) || acres <= 0)
    throw Error('Invalid calculated acreage');
  await write(
    'lot',
    'lot',
    {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: null,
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
    'parcel',
  );
  await link('property_has_lot', 'property', 'lot');
  const rings = parcel.geometry.rings;
  if (!Array.isArray(rings) || !rings.length)
    throw invalidSourceRecord;
  for (const [i, ring] of rings.entries()) {
    if (
      ring.length < 4 ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1))
    )
      throw invalidSourceRecord;
    const polygon = ring.map(([x, y]) => point(x, y));
    // Counterclockwise inner rings are not independent parcels.
    if (
      ring
        .slice(1)
        .reduce(
          (area, [x, y], j) => area + (x - ring[j][0]) * (y + ring[j][1]),
          0,
        ) <= 0
    )
      throw invalidSourceRecord;
    const key = 'geometry_parcel_' + i;
    await write('geometry', key, { polygon }, 'parcel');
    await link('parcel_has_geometry', 'parcel', key);
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
