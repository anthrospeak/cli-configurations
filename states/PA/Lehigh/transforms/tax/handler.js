// City of Allentown. WARDACCTNO is the city parcel number, distinct from PIN + PARNUM.
// Select the 2026 baseline only. No projected increases, parties or billing fields.
const capture = 'parcels';
const url =
  'https://services1.arcgis.com/WUqVDRuvIiIiH2Pl/arcgis/rest/services/Tax_Parcels_With_Proposed_Increase_2027/FeatureServer/0/query';
const fields =
  'WARDACCTNO,WARDACCTNO_1,PIN,CNTYPIN,PARNUM,PARNUM_1,LONUM,HINUM,PROPERTYADDR,CLASS,BLOCK,LOT,ZONING,SUBDIV,UNITS,XLIVUTS,TOTASMT,TaxableLand,TaxableImpr,TotalTaxable,F2026LandTax,F2026ImprovTax,F2026TotalTax';
const query = (id) => ({
  where: ["WARDACCTNO='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});

const validAccount = (id) => typeof id === 'string' && /^(?!0+$)[0-9]{9}$/.test(id);
function exact(obj, fields) {
  return obj && Object.keys(obj).sort().join() === fields.split(',').sort().join();
}
function single(data, fields) {
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    exact(data.features[0]?.attributes, fields)
  );
}

function validResponse(data, id) {
  if (!single(data, fields)) return false;
  const a = data.features[0].attributes;
  return (
    data.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    a.WARDACCTNO === id &&
    a.WARDACCTNO_1 === id &&
    typeof a.PIN === 'string' &&
    /^(?!0+$)\d{12}$/.test(a.PIN) &&
    a.PIN === a.CNTYPIN &&
    typeof a.PARNUM === 'string' &&
    /^(?!0+$)\d{1,3}$/.test(a.PARNUM) &&
    Number(a.PARNUM) === a.PARNUM_1
  );
}
const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/;
const suffixes =
  'St Rd Ave Ln Dr Ct Cir Ter Blvd Way Pl Hwy Trl Pkwy Sq Loop Run Xing Row Hts Plz Pt Aly Cv Pike Rdg Grv Mnr Park Walk Lk Trce Path Ext Byp Crk'.split(
    ' ',
  );
function suffix(value) {
  const full = {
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
  return suffixes.find((s) => s.toUpperCase() === (full[value] || value));
}
function situs(row) {
  // PROPERTYADDR is the site line. Billing, owner, and unverified ZIP fields are excluded.
  if (typeof row.PROPERTYADDR !== 'string') return null;
  const lineParts = row.PROPERTYADDR.trim().split(/\s+/);
  const low = lineParts.shift();
  if (
    typeof row.LONUM !== 'string' ||
    !/^0*[1-9]\d{0,5}[A-Z]?$/.test(row.LONUM) ||
    row.LONUM.replace(/^0+/, '') !== low
  )
    return null;
  let numberText = low;
  if (row.HINUM !== null && row.HINUM !== '') {
    const high = lineParts.shift();
    if (
      typeof row.HINUM !== 'string' ||
      !/^0*[1-9]\d{0,5}$/.test(row.HINUM) ||
      row.HINUM.replace(/^0+/, '') !== high ||
      !/^\d+$/.test(low) ||
      Number(high) <= Number(low)
    )
      return null;
    numberText += '-' + high;
  }
  const a = { Location_Number: numberText, Location_Street: lineParts.join(' ') };
  if (typeof a.Location_Number !== 'string' || typeof a.Location_Street !== 'string') return null;
  const number = a.Location_Number.trim().toUpperCase();
  if (!/^[1-9]\d{0,5}(?:[A-Z]|-[1-9]\d{0,5})?$/.test(number) || /^9{5,}/.test(number)) return null;
  const line = a.Location_Street.trim().toUpperCase().replace(/\s+/g, ' ');
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  if (unit && /^(?:0+|NONE|TBD|UNK|UNKNOWN|NULL|NA)$/.test(unit[1])) return null;
  const words = (unit ? line.slice(0, unit.index) : line).split(' ');
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const type = suffix(words.pop());
  const pre = direction.test(words[0]) ? words.shift() : null;
  const street = words.join(' ');
  if (
    !type ||
    !/^(?:[A-Z][A-Z '-]*|\d+(?:ST|ND|RD|TH))$/.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|TBD|VACANT|BOX|APT|SUITE|STE|UNIT|BLDG|AND|OR|VARIOUS|MULTIPLE|UNAVAILABLE|NO NAME|NO STREET|NOT ASSIGNED|NA)\b/.test(
      street,
    )
  )
    return null;
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    county_name: 'Lehigh',
    state_code: 'PA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  };
}
export async function handler(ctx) {
  const list = ctx.input?.captures?.captures;
  if (!Array.isArray(list) || list.length !== 1 || list[0]?.name !== capture)
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.[capture]) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const request = list[0].request;
  const q = request?.multiValueQueryString;
  const id = /^WARDACCTNO='([0-9]+)'$/.exec(q?.where?.[0])?.[1];
  if (
    !validAccount(id) ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url'
  )
    return ctx.reject('INVALID_REQUEST');
  const archiveId = ctx.input.captures.request_identifier;
  if (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
    return ctx.reject('CONFLICTING_REQUEST_ID');
  if (archiveId != null && archiveId !== id) return ctx.reject('CONFLICTING_REQUEST_ID');
  const expected = query(id);
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    return ctx.reject('INVALID_QUERY');
  const encode = (s) => encodeURIComponent(s).replace(/'/g, '%27').replace(/%20/g, '+');
  const full =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => encode(k) + '=' + encode(v[0]))
      .join('&');
  if (ctx.input.captures.sourceUrl !== full) return ctx.reject('SOURCE_URL_CONFLICT');
  const raw = await ctx.readCapture(capture);
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_JSON');
    throw error;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('SOURCE_TEMPORARY');
  if (!validResponse(data, id)) return ctx.reject('INVALID_PARCEL_RESPONSE');
  return transform(ctx, request, id, data);
}
async function transform(ctx, request, id, data) {
  const { attributes: a } = data.features[0];
  const { x, y } = data.features[0].centroid ?? {};
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < -75.56 ||
    x > -75.4 ||
    y < 40.54 ||
    y > 40.64
  )
    return ctx.reject('INVALID_CENTROID');
  const site = situs(a);
  if (!site) return ctx.reject('INVALID_SITUS');

  for (const v of [a.BLOCK, a.LOT, a.ZONING, a.SUBDIV, a.CLASS, a.UNITS]) {
    if (v !== null && typeof v !== 'string') return ctx.reject('INVALID_PROPERTY_FIELDS');
  }
  const units = a.UNITS?.trim();
  if (units && (!/^\d+$/.test(units) || (a.XLIVUTS != null && Number(units) !== a.XLIVUTS)))
    return ctx.reject('AMBIGUOUS_UNITS');

  const values = [a.TaxableLand, a.TaxableImpr, a.TotalTaxable, a.TOTASMT];
  const taxes = [a.F2026LandTax, a.F2026ImprovTax, a.F2026TotalTax];
  if ([...values, ...taxes].every((v) => v === null)) return ctx.skip('NO_VALUATION');
  if (
    !values.every((v) => Number.isSafeInteger(v) && v >= 0) ||
    a.TaxableLand + a.TaxableImpr !== a.TotalTaxable ||
    a.TotalTaxable > a.TOTASMT
  )
    return ctx.reject('INVALID_VALUATION');
  const cents = taxes.map((v) => Math.round(v * 100));
  if (
    !taxes.every(
      (v, i) =>
        Number.isFinite(v) &&
        v >= 0 &&
        Number.isSafeInteger(cents[i]) &&
        Math.abs(v * 100 - cents[i]) < 1e-5,
    ) ||
    cents[0] + cents[1] !== cents[2]
  )
    return ctx.reject('INVALID_CITY_TAX');
  if (!a.TOTASMT) return ctx.skip('ZERO_ASSESSMENT');
  const trace = (key, entity, field) =>
    ctx.map(capture, ['features', 0, 'attributes', key], { entity, field });
  const source = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to });
  async function entity(type, value, index = '') {
    const name = type + index;
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  ctx.map(capture, ['features', 0, 'centroid', 'x'], { entity: 'location', field: 'longitude' });
  ctx.map(capture, ['features', 0, 'centroid', 'y'], { entity: 'location', field: 'latitude' });

  trace('WARDACCTNO', 'property', 'parcel_identifier');
  trace('WARDACCTNO', 'property', 'property_type');
  for (const k of Object.keys(site))
    if (site[k] && (k.startsWith('street_') || k === 'unit_identifier'))
      trace('PROPERTYADDR', 'normalized_address', k);
  trace('LONUM', 'normalized_address', 'street_number');
  if (a.HINUM) trace('HINUM', 'normalized_address', 'street_number');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  for (const [key, field] of [
    ['ZONING', 'zoning'],
    ['SUBDIV', 'subdivision'],
  ]) {
    if (a[key]?.trim()) {
      property[field] = a[key].trim();
      trace(key, 'property', field);
    }
  }
  if (a.CLASS === 'R' && Number(units) > 0 && Number(units) === a.XLIVUTS) {
    property.number_of_units = a.XLIVUTS;
    property.property_usage_type = 'Residential';
    trace('XLIVUTS', 'property', 'number_of_units');
    trace('CLASS', 'property', 'property_usage_type');
  }
  const location = {
    longitude: x,
    latitude: y,
    section: null,
    range: null,
    township: null,
    block: a.BLOCK?.trim() || null,
    lot: a.LOT?.trim() || null,
  };
  if (location.block) trace('BLOCK', 'location', 'block');
  if (location.lot) trace('LOT', 'location', 'lot');
  await ctx.writeJson(source, request);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents[capture],
  );
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link('property_has_location', 'property', await entity('location', location));
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'City of Allentown tax parcels, 2026 baseline',
      original_url: 'https://www.arcgis.com/home/item.html?id=80252219a3b248deb27f44e0a74f6a68',
    }),
  );

  // The city map explicitly identifies F2026TotalTax as city tax. No county or school bill.
  const tax = {
    tax_year: 2026,
    property_assessed_value_amount: a.TOTASMT,
    city_taxable_value_amount: a.TotalTaxable,
    yearly_tax_amount: a.F2026TotalTax,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  trace('TOTASMT', 'tax', 'property_assessed_value_amount');
  trace('TotalTaxable', 'tax', 'city_taxable_value_amount');
  trace('F2026TotalTax', 'tax', 'yearly_tax_amount');
  trace('F2026TotalTax', 'tax', 'tax_year');
  // Taxable components only establish gross component values for fully taxable parcels.
  if (a.TotalTaxable === a.TOTASMT) {
    tax.property_land_amount = a.TaxableLand;
    tax.property_building_amount = a.TaxableImpr;
    trace('TaxableLand', 'tax', 'property_land_amount');
    trace('TaxableImpr', 'tax', 'property_building_amount');
  }
  await entity('tax', tax);
  await link('property_has_tax', 'property', 'tax');
  await link('tax_has_file', 'tax', 'file');
  await entity('tax_authority', {
    authority_category: 'Municipal',
    authority_name: 'City of Allentown',
    authority_account_identifier: null,
  });
  await link('property_has_tax_authority', 'property', 'tax_authority');
  await link('tax_has_authority', 'tax', 'tax_authority');
}
