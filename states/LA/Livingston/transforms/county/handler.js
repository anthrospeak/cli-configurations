// Livingston Parish Government parcel table. Select situs and parcel evidence only.
const url =
  'https://services6.arcgis.com/mSEzdNclc2tW7uJE/arcgis/rest/services/Livingston_Parish_Parcels/FeatureServer/0/query';
const fields = [
  'ParcelNumb',
  'ParcelNu_1',
  'Address_Nu',
  'Street_Nam',
  'Legal_Desc',
  'Subdivisio',
  'Lot',
  'Block',
  'Section',
  'Township',
  'Range',
  'Assessed_V',
  'HomesteadV',
  'SaleDate',
  'DeedNumber',
  'Book',
  'Page',
];
const validId = (id) =>
  typeof id === 'string' &&
  id.length <= 50 &&
  /^[A-Za-z0-9][A-Za-z0-9 .-]*$/.test(id) &&
  /\d/.test(id) &&
  id.trim() === id;
const query = (id) => ({
  where: ["ParcelNumb='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['false'],
  resultRecordCount: ['2'],
  f: ['json'],
});

const clean = (value) => value?.trim().replace(/\s+/g, ' ') || null;
const compass = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const suffixes =
  'Aly Ave Blvd Br Cir Ct Cv Dr Ext Hwy Ln Loop Park Pkwy Pl Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing'.split(
    ' ',
  );
const longNames = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  COVE: 'Cv',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TRACE: 'Trce',
  TRAIL: 'Trl',
};

function situs(a) {
  const number = clean(a.Address_Nu)?.toUpperCase();
  const line = clean(a.Street_Nam)?.toUpperCase();
  if (!number || !/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5,}/.test(number) || !line)
    return null;
  const unit = / (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  if (
    unit &&
    (/^\d+-\d+$|^[A-Z]-[A-Z]$|^0+$|^(?:NULL|UNKNOWN|NONE|NA|UNIT|APT|TBD|STE|SUITE)$/.test(
      unit[1],
    ) ||
      /\b(?:HWY|HIGHWAY|ROUTE) #/.test(line))
  )
    return null;
  if (/^\d+ +/.test(line)) return null;
  const words = line.slice(0, unit?.index).replace(/\./g, '').split(' ');
  const pre = compass.test(words[0]) ? words.shift() : null;
  const post = compass.test(words.at(-1)) ? words.pop() : null;
  const last = words.at(-1);
  const suffix = longNames[last] || suffixes.find((s) => s.toUpperCase() === last);
  if (suffix) words.pop();
  const name = words.join(' ');
  const route = /^(?:(?:LA|US|STATE) )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name);
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNASSIGNED|UNAVAILABLE|UNNAMED|UNKNOWN|ADDRESS|MISSING|UNDETERMINED|PENDING|NOT AVAILABLE|UNADDRESSED|UNLISTED|NOT ASSIGNED|TEST|NONAME|REDACTED|VACANT|NONE|NULL|TBD|NO NAME|NO ADDRESS|N A|NA|PO BOX|P O BOX|LOT|TRLR|BLDG|UNIT|APT|STE|SUITE|MULTIPLE|VARIOUS|AND|OR|X+)\b/.test(
      name,
    ) ||
    words.some((w) => compass.test(w)) ||
    (!route && !suffix && !/^[A-Z][A-Z'-]{2,}$/.test(name)) ||
    /(?:^| )(?:RD|ROAD|DR|DRIVE|STREET|LN|LANE|COURT|CT|AVE|AVENUE|CIR|BLVD|WAY)(?: |$)/.test(name)
  )
    return null;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit?.[1] || null,
    route_number: route?.[1] || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Livingston',
    state_code: 'LA',
    country_code: 'US',
  };
}
// SaleDate is a local calendar date stored as text with a midnight suffix.
function saleDate(value) {
  const match = /^([A-Z][a-z]{2}) (\d{1,2}) (\d{4}) 12:00AM$/.exec(value);
  if (!match) return null;
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(match[1]);
  const day = Number(match[2]),
    year = Number(match[3]);
  const date = new Date(Date.UTC(year, month, day));
  if (
    year < 1700 ||
    date.getTime() > Date.now() ||
    month < 0 ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day
  )
    return null;
  return date.toISOString().slice(0, 10);
}
export async function handler(ctx) {
  const captures = ctx.input?.captures?.captures;
  if (!Array.isArray(captures) || captures.length !== 1 || captures[0]?.name !== 'parcel')
    return ctx.reject('INVALID_CAPTURE_LIST');
  if (!ctx.input.capture_documents) return ctx.block('EMBED_CAPTURES_REQUIRED');
  if (!ctx.input.capture_documents.parcel) return ctx.reject('MISSING_DOCUMENT');
  const request = captures[0].request;
  const q = request?.multiValueQueryString;
  const id = /^ParcelNumb='([^']+)'$/.exec(q?.where?.[0])?.[1];
  if (!validId(id)) return ctx.reject('INVALID_QUERY');
  const expected = query(id);
  if (
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).length !== 3 ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    return ctx.reject('INCORRECT_REQUEST');
  const selector = ctx.input.captures.request_identifier;
  if (selector != null && selector !== id) return ctx.reject('CONFLICTING_SELECTOR');
  const raw = ctx.readCaptureBytes('parcel').toString();
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    return ctx.reject('MALFORMED_RESPONSE');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('GIS_UNAVAILABLE');
  if (data?.error) return ctx.reject('GIS_ERROR');
  if (
    !Array.isArray(data?.features) ||
    data.features.length !== 1 ||
    (data.exceededTransferLimit !== undefined && data.exceededTransferLimit !== false)
  )
    return ctx.reject('MISSING_OR_AMBIGUOUS_PARCEL');
  const a = data.features[0]?.attributes;
  if (a?.ParcelNumb !== id || a.ParcelNu_1 !== id) return ctx.reject('CONFLICTING_PARCEL_ID');
  if (
    !Array.isArray(data.fields) ||
    data.fields.length !== fields.length ||
    Object.keys(a).length !== fields.length ||
    fields.some(
      (k) =>
        !Object.hasOwn(a, k) ||
        !data.fields.some((f) => f?.name === k) ||
        (!['Assessed_V', 'HomesteadV'].includes(k) && a[k] !== null && typeof a[k] !== 'string'),
    )
  )
    return ctx.reject('INVALID_PROJECTION');
  const address = situs(a);
  if (!address) return ctx.reject('MISSING_OR_AMBIGUOUS_SITUS');
  const legal = clean(a.Legal_Desc);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal && !/^[-. ]+$/.test(legal) ? legal : null,
  };
  const subdivision = clean(a.Subdivisio);
  if (subdivision && !/^(?:NOT A SUBDIVISION|NONE|N\/A|UNKNOWN|UNSUBDIVIDED)$/i.test(subdivision))
    property.subdivision = subdivision;
  const location = {
    lot: clean(a.Lot),
    block: clean(a.Block),
    section: clean(a.Section),
    township: clean(a.Township),
    range: clean(a.Range),
  };
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(([key, [v]]) => key + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
      .join('&');

  const assessed = a.Assessed_V;
  if (assessed !== null && (!Number.isFinite(assessed) || assessed < 0))
    return ctx.reject('INVALID_ASSESSMENT');
  const tax =
    assessed === null
      ? null
      : {
          tax_year: null,
          property_assessed_value_amount: assessed,
          property_building_amount: null,
          monthly_tax_amount: null,
          period_start_date: null,
          period_end_date: null,
        };

  const rawDate = clean(a.SaleDate);
  const date = rawDate && saleDate(rawDate);
  if (rawDate && !date) return ctx.reject('INVALID_SALE_DATE');

  const deed = {};
  if (date) {
    for (const [key, field] of [
      ['DeedNumber', 'instrument_number'],
      ['Book', 'book'],
      ['Page', 'page'],
    ]) {
      const value = clean(a[key]);
      if (value && /^[0-9A-Z][0-9A-Z./ -]*$/i.test(value) && /[1-9]/.test(value))
        deed[field] = value;
    }
  }
  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field });
  trace('ParcelNumb', 'property', 'parcel_identifier');
  if (property.property_legal_description_text)
    trace('Legal_Desc', 'property', 'property_legal_description_text');
  if (property.subdivision) trace('Subdivisio', 'property', 'subdivision');
  for (const [key, value] of Object.entries(location))
    if (value) trace(key[0].toUpperCase() + key.slice(1), 'location', key);
  for (const [key, value] of Object.entries(address)) {
    if (!value || ['county_name', 'state_code', 'country_code'].includes(key)) continue;
    trace(key === 'street_number' ? 'Address_Nu' : 'Street_Nam', 'normalized_address', key);
  }
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  const source = 'source_http_request';
  async function entity(type, body) {
    await ctx.writeJson(type, body);
    await link(type + '_has_source_http_request', type, source);
    return type;
  }
  await ctx.writeJson(source, request);
  await link('source_http_request_has_source_document', source, ctx.input.capture_documents.parcel);
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', address));
  if (Object.values(location).some(Boolean))
    await link('property_has_location', 'property', await entity('location', location));
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Livingston Parish Government parcel record',
      original_url: href,
    }),
  );
  // Only a single tract with an explicit acreage and one complete survey reference.
  const tract = /^-*\s*(\d+(?:\.\d+)?) ACRES? BEING TRACT [A-Z0-9-]+ SEC \d+-\d+-\d+$/i.exec(legal);
  if (tract && Number.isFinite(Number(tract[1])) && Number(tract[1]) > 0) {
    trace('Legal_Desc', 'lot', 'lot_size_acre');
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_size_acre: Number(tract[1]),
        lot_type: null,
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

  trace('ParcelNumb', 'parcel', 'parcel_identifier');
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }));

  if (tax) {
    trace('Assessed_V', 'tax', 'property_assessed_value_amount');
    await link('property_has_tax', 'property', await entity('tax', tax));
  }

  if (date) {
    trace('SaleDate', 'sales_history', 'ownership_transfer_date');
    await link(
      'property_has_sales_history',
      'property',
      await entity('sales_history', { ownership_transfer_date: date }),
    );

    if (Object.keys(deed).length) {
      for (const [field, key] of Object.entries({
        instrument_number: 'DeedNumber',
        book: 'Book',
        page: 'Page',
      }))
        if (deed[field]) trace(key, 'deed', field);
      await link('sales_history_has_deed', 'sales_history', await entity('deed', deed));
    }
  }
}
