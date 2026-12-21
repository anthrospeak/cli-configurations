// City of Grand Rapids Public Planning Map. Only property-site fields for address.
const fields =
  'PNUM,PPN_TEXT,PROPERTYADDRESS,PROPADDRESSNUMBER,PROPADDSTREET,PROPADDRESSCITY,PROPADDRESSSTATE_ZIPCODE,GOVERNMENTALUNIT,TAXPARCEL_FLAG,CONDO_FLAG,COMMONELEMENT_FLAG,PROPERTYCLASS,LEGAL_DESC,ACREAGE,SEVTRIBUNAL1,TAXABLETRIBUNAL1,SEVTRIBUNAL2,TAXABLETRIBUNAL2'.split(
    ',',
  );
function isParcel(id) {
  return typeof id === 'string' && /^41-\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);
}
function request(id) {
  return {
    url: 'https://maps.grcity.us/arcgis/rest/services/ArcGIS_Online/Public_Planning_Map/MapServer/2/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PNUM='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const row = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    row?.PNUM === id &&
    row.PPN_TEXT === id.replace(/-/g, '') &&
    Object.keys(row).length === fields.length &&
    fields.every((k) => Object.hasOwn(row, k))
  );
}
// Fixed-width address components must agree with the printed property address.
const clean = (value) => value?.trim().toUpperCase().replace(/\s+/g, ' ') ?? '';
const suffixes =
  'Ave Blvd Cir Ct Dr Hwy Ln Pkwy Pl Rd Sq St Ter Trl Way Xing Run Path Loop'.split(
    ' ',
  );
function address(a) {
  const number = clean(a.PROPADDRESSNUMBER),
    street = clean(a.PROPADDSTREET),
    printed = clean(a.PROPERTYADDRESS);
  const city = clean(a.PROPADDRESSCITY);
  const postal = /^(MI) *(495\d{2})(?:-?(\d{4}))?$/.exec(
    clean(a.PROPADDRESSSTATE_ZIPCODE),
  );
  if (
    !postal ||
    city !== 'GRAND RAPIDS' ||
    !/^[1-9]\d{0,4}$/.test(number) ||
    number === '99999' ||
    printed !== number + ' ' + street
  )
    return null;
  const parts =
    /^(.+?) (NE|NW|SE|SW)(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      street,
    );
  if (
    !parts ||
    /^(?:0+|UNKNOWN|NONE|NULL|UNIT|APT|STE|SUITE|X+)$/.test(parts[3] ?? '')
  )
    return null;
  const words = parts[1].split(' ');
  const suffix = suffixes.find((x) => x.toUpperCase() === words.at(-1));
  if (!suffix) return null;
  words.pop();
  const pre =
    words.length > 1 && /^(N|S|W|E)$/.test(words[0]) ? words.shift() : null;
  const name = words.join(' ');
  if (
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:P[ .]*O[ .]*BOX|UNIT|STE|SUITE|APT|LOT|BLDG|UNKNOWN|NONE|NULL|UNNAMED|UNASSIGNED|TBD|VACANT|ADDRESS|VARIOUS|MULTIPLE|X+|N|S|E|W|NE|NW|SE|SW)\b/.test(
      name,
    )
  )
    return null;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: parts[2],
    street_suffix_type: suffix,
    unit_identifier: parts[3] ?? null,
    city_name: city,
    state_code: postal[1],
    postal_code: postal[2],
    plus_four_postal_code: postal[3] ?? null,
    county_name: 'Kent',
    country_code: 'US',
    route_number: null,
  };
}

// The public MapServer returns polygons only. Compute the area-weighted
// centroid in the supplied WGS84 plane relative to the first vertex.
function boundary(rings) {
  if (!Array.isArray(rings) || !rings.length) return null;
  const origin = rings[0]?.[0];
  let area = 0,
    x = 0,
    y = 0;
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -85.86 ||
          p[0] > -85.41 ||
          p[1] < 42.84 ||
          p[1] > 43.06,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null;
    let signed = 0;
    for (let i = 1; i < ring.length; i++) {
      const ax = ring[i - 1][0] - origin[0],
        ay = ring[i - 1][1] - origin[1],
        bx = ring[i][0] - origin[0],
        by = ring[i][1] - origin[1];
      const cross = ax * by - ay * bx;
      signed += cross;
      x += (ax + bx) * cross;
      y += (ay + by) * cross;
    }
    if (signed === 0) return null;
    if (signed > 0) return { hole: true };
    area += signed;
  }
  return {
    longitude: origin[0] + x / (3 * area),
    latitude: origin[1] + y / (3 * area),
  };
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
function matches(req, id) {
  const expected = request(id),
    q = req?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    req?.method === 'GET' &&
    req.url === expected.url &&
    req.headers == null &&
    req.body == null &&
    req.json == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    )
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    captures = archive?.captures;
  if (
    !Array.isArray(captures) ||
    captures.length !== 1 ||
    captures[0]?.name !== 'parcels'
  )
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const req = captures[0].request;
  const id =
    archive.request_identifier ??
    /^PNUM='([^']+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
  if (
    !isParcel(id) ||
    !matches(req, id) ||
    archive.sourceUrl !== href(req) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH');
  let data;
  try {
    data = JSON.parse(await ctx.readCapture('parcels'));
  } catch {
    return ctx.reject('MALFORMED_PARCEL_CAPTURE');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('PARCEL_SERVICE_UNAVAILABLE');
  if (!exact(data, id)) return ctx.reject('CONFLICTING_OR_INCOMPLETE_PARCEL');
  const { attributes: a, geometry } = data.features[0];
  if (
    fields.some(
      (k) =>
        !k.includes('TRIBUNAL') &&
        k !== 'ACREAGE' &&
        a[k] != null &&
        typeof a[k] !== 'string',
    )
  )
    return ctx.reject('INVALID_PARCEL_FIELDS');
  // The service also has outlying polygons whose city text is unreliable.
  if (
    !/^\d{2}$/.test(clean(a.GOVERNMENTALUNIT)) ||
    !['TAXPARCEL_FLAG', 'COMMONELEMENT_FLAG', 'CONDO_FLAG'].every((k) =>
      ['YES', 'NO'].includes(clean(a[k])),
    )
  )
    return ctx.reject('INVALID_PARCEL_FLAGS');
  if (
    clean(a.GOVERNMENTALUNIT) !== '51' ||
    clean(a.TAXPARCEL_FLAG) !== 'YES' ||
    clean(a.COMMONELEMENT_FLAG) === 'YES'
  )
    return ctx.skip('OUTSIDE_CITY_TAX_PARCELS');
  if (
    /^0*$/.test(clean(a.PROPADDRESSNUMBER)) &&
    /^0?(?: |$)/.test(clean(a.PROPERTYADDRESS))
  )
    return ctx.skip('NO_NUMBERED_SITE');
  const site = address(a);
  if (!site) return ctx.reject('INVALID_OR_CONFLICTING_SITUS');
  const code = clean(a.PROPERTYCLASS);
  if (code && !/^\d{3}$/.test(code))
    return ctx.reject('INVALID_PROPERTY_CLASS');
  const condo = code === '407' || clean(a.CONDO_FLAG) === 'YES';
  if (condo && !site.unit_identifier)
    return ctx.reject('MISSING_CONDOMINIUM_UNIT');
  const rings = geometry?.rings;
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326
  )
    return ctx.reject('INVALID_SPATIAL_REFERENCE');
  const center = boundary(rings);
  if (!center) return ctx.reject('INVALID_BOUNDARY');
  if (center.hole) return ctx.block('UNSUPPORTED_INTERIOR_RING');
  // LEGAL_DESC is limited to 255 characters. A full field may be truncated.
  const text = a.LEGAL_DESC?.trim();
  const legal =
    text && text.length < 255 && !/^(?:NONE|UNKNOWN|NULL|N\/A)$/i.test(text)
      ? text
      : null;
  const p = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  const location = {
    ...center,
    lot: null,
    block: null,
    township: null,
    range: null,
    section: null,
  };
  const plat = /^([^*]+)\* *([A-Z][A-Z0-9 &'.-]*)(?:\*|$)/.exec(legal ?? '');
  if (plat && /\bLOT \d/.test(plat[1])) {
    p.subdivision = plat[2].trim();
    const lot =
      /^(?:PART OF |[NSEW] [\d.]+ FT OF )?LOT (\d+)(?: BLK (\d+))? *$/.exec(
        plat[1],
      );
    location.lot = lot?.[1] ?? null;
    const block = /\bBLK (\d+) *$/.exec(plat[1]);
    if (block && plat[1].match(/\bBLK\b/g).length === 1)
      location.block = block[1];
  }
  if (/^[1-4](?:0[123]|10)$/.test(code) || code === '407')
    p.property_usage_type = {
      1: 'Agricultural',
      2: 'Commercial',
      3: 'Industrial',
      4: 'Residential',
    }[code[0]];
  if (/^[1-6]01$/.test(code)) p.build_status = 'Improved';
  if (/^[1-6]02$/.test(code)) p.build_status = 'VacantLand';
  if (condo) p.ownership_estate_type = 'Condominium';
  // Pair only equally numbered tribunal fields. Neither slot carries a tax
  // year. There is no basis for labeling either as the current bill.
  const assessments = [];
  for (const slot of ['1', '2']) {
    const sev = a['SEVTRIBUNAL' + slot],
      taxable = a['TAXABLETRIBUNAL' + slot];
    if (
      [sev, taxable].some(
        (v) => v != null && (!Number.isSafeInteger(v) || v < 0),
      ) ||
      (sev != null && taxable != null && taxable > sev)
    )
      return ctx.reject('INVALID_ASSESSMENT');
    if (!sev && !taxable) continue;
    const same = assessments.find(
      (t) => t.sev === sev && t.taxable === taxable,
    );
    if (same) same.slots.push(slot);
    else assessments.push({ slots: [slot], sev, taxable });
  }
  if (!assessments.length) return ctx.skip('NO_ASSESSMENT');
  const original_url = href(req);
  const file = {
    name: 'Grand Rapids Public Planning Map parcel ' + id,
    original_url,
  };
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  const source = 'source_http_request_parcels';
  async function link(type, from, to) {
    await ctx.writeRelationship({
      type,
      from,
      to,
      name: 'rel_' + type + '_' + from + '_' + to,
    });
  }
  async function put(type, value, name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  trace('PNUM', 'property', 'parcel_identifier');
  for (const field of ['build_status', 'property_usage_type'])
    if (p[field]) trace('PROPERTYCLASS', 'property', field);
  if (condo)
    trace(
      code === '407' ? 'PROPERTYCLASS' : 'CONDO_FLAG',
      'property',
      'ownership_estate_type',
    );
  for (const field of ['property_legal_description_text', 'subdivision'])
    if (p[field]) trace('LEGAL_DESC', 'property', field);
  for (const field of ['lot', 'block'])
    if (location[field]) trace('LEGAL_DESC', 'location', field);
  for (const field of ['latitude', 'longitude'])
    ctx.map('parcels', ['features', 0, 'geometry', 'rings'], {
      entity: 'location',
      field,
    });
  for (const [field, key] of Object.entries({
    street_number: 'PROPADDRESSNUMBER',
    street_name: 'PROPADDSTREET',
    street_suffix_type: 'PROPADDSTREET',
    street_pre_directional_text: 'PROPADDSTREET',
    street_post_directional_text: 'PROPADDSTREET',
    unit_identifier: 'PROPADDSTREET',
    city_name: 'PROPADDRESSCITY',
    postal_code: 'PROPADDRESSSTATE_ZIPCODE',
    plus_four_postal_code: 'PROPADDRESSSTATE_ZIPCODE',
    state_code: 'PROPADDRESSSTATE_ZIPCODE',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  await ctx.writeJson(source, req);
  await put('property', p);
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
  await link('property_has_file', 'property', await put('file', file));
  for (const { slots, sev, taxable } of assessments) {
    const name = 'tax_' + slots[0];
    const tax = {
      tax_year: null,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (sev != null) tax.property_assessed_value_amount = sev;
    if (taxable != null) tax.property_taxable_value_amount = taxable;
    for (const slot of slots) {
      if (sev != null)
        trace('SEVTRIBUNAL' + slot, name, 'property_assessed_value_amount');
      if (taxable != null)
        trace('TAXABLETRIBUNAL' + slot, name, 'property_taxable_value_amount');
    }
    await link('property_has_tax', 'property', await put('tax', tax, name));
    await link('tax_has_file', name, 'file');
  }
}
