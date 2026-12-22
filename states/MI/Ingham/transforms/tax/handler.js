// Ingham County Drain Office, fixed 2026 parcel layer. Request situs fields only for address.
const fields =
  'PARCELNUM,PROPADDRNU,PROPADDRDI,PROPSTREET,UNITORAPT,PROPCITY,PROPSTATE,PROPZIP,PropAddress,PROPCLASS,TOTALACRES,MBORSEV,MBORTAX_0,HOMESTEAD'.split(
    ',',
  );
const isParcel = (id) =>
  typeof id === 'string' && /^33-\d{2}-\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);

function request(id) {
  return {
    url: 'https://services3.arcgis.com/ySzhFSJfYeginRjx/arcgis/rest/services/Ingham_Parcels_2026/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PARCELNUM='" + id + "'"],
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
  const row = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    row?.PARCELNUM === id &&
    Object.keys(row).length === fields.length &&
    fields.every((k) => Object.hasOwn(row, k))
  );
}
// Compare the printed site against all street components. An omitted suffix stays absent.
const clean = (s) => (s ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
const unknown =
  /\b(?:UNKNOWN|REDACTED|UNDEFINED|NONE|NULL|VACANT|TBD|N\/?A|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDETERMINED|VARIOUS|MULTIPLE|ADDRESS|NO SITE|NOT ASSIGNED|NOT AVAILABLE|X+)\b/;
const directions = /^(N|S|W|E|NW|NE|SW|SE)$/;
const types =
  'Ave Blvd Cir Ct Dr Hwy Ln Pkwy Pl Rd Sq St Ter Trl Way Xing Run Path Loop'.split(
    ' ',
  );
const spelled = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
};
function address(a) {
  if (
    [
      'PROPADDRDI',
      'PROPSTREET',
      'UNITORAPT',
      'PROPCITY',
      'PROPSTATE',
      'PROPZIP',
      'PropAddress',
    ].some((k) => a[k] !== null && typeof a[k] !== 'string')
  )
    return null;
  const street = clean(a.PROPSTREET),
    pre = clean(a.PROPADDRDI),
    city = clean(a.PROPCITY),
    zip = clean(a.PROPZIP);
  const number = String(a.PROPADDRNU);
  const line = [number, pre, street].filter(Boolean).join(' ');
  const printed = clean(a.PropAddress);
  const marker = /^(?:(?:UNIT|SUITE|STE|APT) |# ?)?([A-Z0-9]+(?:-[A-Z0-9]+)*)$/;
  const unitText = clean(a.UNITORAPT);
  const unit = marker.exec(unitText)?.[1];
  if (
    !Number.isInteger(a.PROPADDRNU) ||
    !/^[1-9]\d{0,5}$/.test(number) ||
    /^9{5,}$/.test(number) ||
    clean(a.PROPSTATE) !== 'MI' ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^4[89]\d{3}(-\d{4})?$/.test(zip) ||
    (pre && !directions.test(pre)) ||
    [street, city, unitText].some((x) => unknown.test(x)) ||
    (unitText && (!unit || /^(?:UNIT|APT|SUITE|STE|0+)$/.test(unit))) ||
    (printed !== line &&
      !(
        unit &&
        printed.startsWith(line + ' ') &&
        marker.exec(printed.slice(line.length + 1))?.[1] === unit
      ))
  )
    return null;
  const words = street.split(' ');
  const post =
    words.length > 2 && directions.test(words.at(-1)) ? words.pop() : null;
  const last = words.at(-1);
  const suffix = spelled[last] || types.find((t) => t.toUpperCase() === last);
  if (suffix) words.pop();
  const name = words.join(' ');
  if (
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:P[ .]*O[ .]*BOX|APT|UNIT|STE|SUITE|LOT|BLDG|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    )
  )
    return null;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit || null,
    city_name: city,
    state_code: 'MI',
    county_name: 'Ingham',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    route_number: null,
  };
}

// Michigan Treasury property class codes distinguish improved, vacant and common elements.
function property(a) {
  const p = {
    parcel_identifier: a.PARCELNUM,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const code = a.PROPCLASS;
  const use = {
    1: 'Agricultural',
    2: 'Commercial',
    3: 'Industrial',
    4: 'Residential',
  };
  if (/^[1-4](?:0[123]|10)$/.test(String(code)) || code === 407)
    p.property_usage_type = use[Math.floor(code / 100)];
  if (/^[1-6]01$/.test(String(code))) p.build_status = 'Improved';
  if (/^[1-6]02$/.test(String(code))) p.build_status = 'VacantLand';
  if (code === 407) p.ownership_estate_type = 'Condominium';
  return p;
}

function inExtent(x, y) {
  // Rounded outwards from the published layer extent. Never use road coordinates as parcel coordinates.
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= -84.61 &&
    x <= -84.13 &&
    y >= 42.42 &&
    y <= 42.78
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
    /^PARCELNUM='([^']+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1];
  if (
    !isParcel(id) ||
    !matches(req, id) ||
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
  const { attributes: a, centroid: c } = data.features[0];
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !inExtent(c?.x, c?.y)
  )
    return ctx.reject('INVALID_PARCEL_CENTROID');
  if (a.PROPCLASS != null && !Number.isSafeInteger(a.PROPCLASS))
    return ctx.reject('INVALID_PROPERTY_CLASS');
  if (
    a.PROPADDRNU === 0 &&
    typeof a.PropAddress === 'string' &&
    /^0(?: |$)/.test(clean(a.PropAddress))
  )
    return ctx.skip('NO_NUMBERED_SITE');
  const site = address(a);
  if (!site) return ctx.reject('INVALID_OR_CONFLICTING_SITUS');
  const p = property(a);
  if (p.ownership_estate_type === 'Condominium' && !site.unit_identifier)
    return ctx.reject('MISSING_CONDOMINIUM_UNIT');
  const location = {
    latitude: c.y,
    longitude: c.x,
    township: null,
    range: null,
    section: null,
    lot: null,
    block: null,
  };
  // MBOR reports the equalized assessment and taxable value, not a bill.
  // Year is fixed by the Ingham_Parcels_2026 layer in the verified request.
  const { MBORSEV: sev, MBORTAX_0: taxable, HOMESTEAD: homestead } = a;
  if (
    [sev, taxable, homestead].some(
      (v) => v != null && (!Number.isSafeInteger(v) || v < 0),
    ) ||
    homestead > 100 ||
    (sev != null && taxable != null && taxable > sev)
  )
    return ctx.reject('INVALID_ASSESSMENT');
  if (sev == null && taxable == null) return ctx.skip('NO_ASSESSMENT');
  const tax = {
    tax_year: 2026,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (sev != null) tax.property_assessed_value_amount = sev;
  if (taxable != null) tax.property_taxable_value_amount = taxable;
  const original_url =
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  const file = {
    name: 'Ingham County Drain Office 2026 parcel ' + id,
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
  trace('PARCELNUM', 'property', 'parcel_identifier');
  for (const field of [
    'build_status',
    'property_usage_type',
    'ownership_estate_type',
  ])
    if (p[field]) trace('PROPCLASS', 'property', field);
  for (const [field, key] of Object.entries({
    street_number: 'PROPADDRNU',
    street_name: 'PROPSTREET',
    street_pre_directional_text: 'PROPADDRDI',
    street_suffix_type: 'PROPSTREET',
    street_post_directional_text: 'PROPSTREET',
    unit_identifier: 'UNITORAPT',
    city_name: 'PROPCITY',
    state_code: 'PROPSTATE',
    postal_code: 'PROPZIP',
    plus_four_postal_code: 'PROPZIP',
  }))
    if (site[field]) trace(key, 'normalized_address', field);
  for (const [k, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcels', ['features', 0, 'centroid', k], {
      entity: 'location',
      field,
    });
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
  if (sev != null) trace('MBORSEV', 'tax', 'property_assessed_value_amount');
  if (taxable != null)
    trace('MBORTAX_0', 'tax', 'property_taxable_value_amount');
  await link('property_has_tax', 'property', await put('tax', tax));
  await link('tax_has_file', 'tax', 'file');
  // Agricultural exemptions can share the percentage field. Only report residential homesteads.
  if (homestead > 0 && p.property_usage_type === 'Residential') {
    trace('HOMESTEAD', 'tax_exemption', 'exemption_type');
    await link(
      'tax_has_exemptions',
      'tax',
      await put('tax_exemption', {
        tax_year: tax.tax_year,
        exemption_type: 'Homestead',
      }),
    );
  }
}
