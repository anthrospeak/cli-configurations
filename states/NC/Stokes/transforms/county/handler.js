// NC OneMap, Stokes County. Exclude owner and mailing fields.
const fields =
  'parno,nparno,stcntyfips,cntyname,sstate,siteadd,sunit,scity,szip,saddno,saddpref,saddstname,saddstr,saddsttyp,saddstsuf,legdecfull,subdivisio,struct,structyear,parusedesc,gisacres,parvaltype,presentval,parval,landval,improvval,saledate,saledatetx'.split(
    ',',
  );
const pin = (id) => typeof id === 'string' && /^(?!0{10}$)\d{10}$/.test(id);
function query(id) {
  return {
    method: 'GET',
    url: 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query',
    multiValueQueryString: {
      where: ["stcntyfips='37169' AND parno='" + id + "'"],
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
    a?.parno === id &&
    a.nparno === '37169_' + id &&
    a.stcntyfips === '37169' &&
    a.cntyname === 'Stokes' &&
    a.sstate === 'NC' &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
const clean = (value) => value?.trim().replace(/\s+/g, ' ').toUpperCase() || '';
const suffixes =
  'Rd St Ln Dr Ct Trl Ave Way Cir Pl Blvd Loop Ter Hwy Path Run Trce Pkwy Sq Xing Pt Cv Aly Park Ext Bnd Walk Vw Crk Grv Holw Mnr Mtn Rdg Hl'.split(
    ' ',
  );
const direction = /^(N|NE|E|SE|S|SW|W|NW)$/;
const invalid =
  /\b(?:BOX|UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|UNAVAILABLE|VACANT|MULTIPLE|VARIOUS|MISSING|NOT AVAILABLE|REDACTED|NA|TBA|UNK|TEST)\b/;
function address(a) {
  const line = clean(a.siteadd);
  const match =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+))?$/.exec(
      line,
    );
  if (!match || invalid.test(line)) return null;
  const [, number, street, inline] = match;
  const separate = clean(a.sunit).replace(
    /^(?:APT |UNIT |STE |SUITE |#\s*)/,
    '',
  );
  const unit = inline || separate;
  if (
    (clean(a.sunit) && !separate) ||
    /^(?:UNIT|APT|STE|SUITE)$/.test(separate) ||
    (inline && separate && inline !== separate) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        invalid.test(unit) ||
        /^0+$/.test(unit)))
  )
    return null;
  const city = clean(a.scity),
    zip = clean(a.szip);
  if (
    (city && (!/^[A-Z][A-Z '.-]+$/.test(city) || invalid.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip))
  )
    return null;
  const parts = street.split(' ');
  const pre = direction.test(parts[0]) ? parts.shift() : null;
  const post = direction.test(parts.at(-1)) ? parts.pop() : null;
  const suffix = suffixes.find((s) => s.toUpperCase() === parts.at(-1)) || null;
  if (suffix) parts.pop();
  const name = parts.join(' ');
  const route = /^(?:US |NC )?HWY (\d+[A-Z]?)$/.exec(name);
  if (
    !route &&
    (!suffix ||
      !/^[A-Z][A-Z '-]*$/.test(name) ||
      /\b(?:APT|UNIT|LOT|STE|SUITE|BLDG|AND|OR|RD|LN|DR|CT|STREET|ROAD)\b/.test(
        name,
      ) ||
      parts.some((p) => direction.test(p)))
  )
    return null;
  for (const [field, val] of Object.entries({
    saddno: number,
    saddpref: pre,
    saddstname: street,
    saddstr: name,
    saddsttyp: suffix,
    saddstsuf: post,
  })) {
    if (clean(a[field]) && clean(a[field]) !== clean(val)) return null;
  }
  return {
    country_code: 'US',
    state_code: a.sstate,
    county_name: a.cntyname,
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
  p.x > -80.6 &&
  p.x < -79.9 &&
  p.y > 36.2 &&
  p.y < 36.6;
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
    /parno='(\d+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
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
  const numbers = [
    'structyear',
    'saledate',
    'gisacres',
    'landval',
    'improvval',
    'parval',
  ];
  if (
    fields.some(
      (k) => !numbers.includes(k) && a[k] != null && typeof a[k] !== 'string',
    )
  )
    return ctx.reject('INVALID_ATTRIBUTE_TYPE');
  if (!clean(a.siteadd) || /^0+(?: |$)/.test(clean(a.siteadd)))
    return ctx.skip('NO_SITUS');
  const site = address(a);
  if (!site) return ctx.reject('INVALID_SITUS');
  if (data.spatialReference?.wkid !== 4326 || !point(centroid))
    return ctx.reject('INVALID_CENTROID');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: a.legdecfull?.trim() || null,
  };
  if (
    clean(a.subdivisio) &&
    !invalid.test(clean(a.subdivisio)) &&
    !/^(?:0+|N\/A)$/.test(clean(a.subdivisio))
  )
    property.subdivision = a.subdivisio.trim();
  const structure = clean(a.struct),
    usage = clean(a.parusedesc),
    year = a.structyear;
  if (
    !['Y', 'N', 'U', ''].includes(structure) ||
    (usage === 'VACANT' && structure === 'Y') ||
    (usage === 'SINGLE FAMILY RES' && structure === 'N')
  )
    return ctx.reject('CONFLICTING_STRUCTURE');
  // NC OneMap defines STRUCTYEAR as the primary building's year.
  if (
    year != null &&
    year !== 0 &&
    (!Number.isInteger(year) ||
      year < 1600 ||
      year > new Date().getUTCFullYear() ||
      structure === 'N' ||
      usage === 'VACANT')
  )
    return ctx.reject('INVALID_STRUCTURE_YEAR');
  if (structure === 'Y') property.build_status = 'Improved';
  if (usage === 'VACANT' && structure === 'N')
    property.build_status = 'VacantLand';
  if (usage === 'SINGLE FAMILY RES') {
    property.property_usage_type = 'Residential';
    if (year && structure === 'Y')
      property.property_structure_built_year = year;
  }
  const legal = clean(a.legdecfull);
  // Stokes encodes simple lot and plat references as LO: and PL:.
  const lot = /^LO:(\d+[A-Z]?)(?: PL:\d+-\d+)?$/.exec(legal);
  function token(tag) {
    if (/\b(?:AND|THRU|TO|LOTS|PART|PT)\b|[&,]/.test(legal)) return null;
    const parts = legal.split(' ');
    const i = parts.indexOf(tag);
    if (
      i < 0 ||
      i !== parts.lastIndexOf(tag) ||
      !/^\d+[A-Z]?$/.test(parts[i + 1] || '') ||
      /^\d/.test(parts[i + 2] || '')
    )
      return null;
    return parts[i + 1];
  }
  const location = {
    longitude: centroid.x,
    latitude: centroid.y,
    section: null,
    township: null,
    range: null,
    block: token('BLOCK'),
    lot: lot?.[1] || token('LOT'),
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
  if (a.gisacres != null && (!Number.isFinite(a.gisacres) || a.gisacres < 0))
    return ctx.reject('INVALID_ACREAGE');
  // Esri exterior rings are clockwise. Publishing a hole as another polygon
  // would add land to the parcel. Keep those boundaries in the capture only.
  let hasHole = false;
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
  }
  if (hasHole && rings.length === 1)
    return ctx.reject('INVALID_RING_ORIENTATION');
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
  trace('parno', 'property', 'parcel_identifier');
  if (property.property_legal_description_text)
    trace('legdecfull', 'property', 'property_legal_description_text');
  if (property.property_structure_built_year)
    trace('structyear', 'property', 'property_structure_built_year');
  if (property.property_usage_type)
    trace('parusedesc', 'property', 'property_usage_type');
  if (property.subdivision) trace('subdivisio', 'property', 'subdivision');
  if (property.build_status)
    trace(
      property.build_status === 'VacantLand' ? 'parusedesc' : 'struct',
      'property',
      'build_status',
    );
  for (const field of ['lot', 'block'])
    if (location[field]) trace('legdecfull', 'location', field);
  for (const [k, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', k], {
      entity: 'location',
      field,
    });
  const siteKeys = {
    state_code: 'sstate',
    county_name: 'cntyname',
    city_name: 'scity',
    postal_code: 'szip',
    plus_four_postal_code: 'szip',
    unit_identifier: clean(a.sunit) ? 'sunit' : 'siteadd',
  };
  for (const [key, value] of Object.entries(site))
    if (value && key !== 'country_code')
      trace(siteKeys[key] || 'siteadd', 'normalized_address', key);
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
      name: 'Stokes County NC OneMap parcel ' + id + '.json',
      original_url: archive.sourceUrl,
    }),
  );
  trace('parno', 'parcel', 'parcel_identifier');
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
  if (a.gisacres > 0) {
    trace('gisacres', 'lot', 'lot_size_acre');
    trace('gisacres', 'lot', 'lot_type');
    await link(
      'property_has_lot',
      'property',
      await put('lot', {
        lot_size_acre: a.gisacres,
        lot_type:
          a.gisacres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
        lot_length_feet: null,
        lot_width_feet: null,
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
