const validPin = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d-\d{2}-\d{2}-\d{2}-\d{3}-\d{3}(?:\.\d{3})?$/.test(id);
// Illinois Department of Revenue, MyDec PTAX-203. Select property and deed
// facts only. Line 1 Unit is the lot measurement unit, not an apartment.
const capture = 'transfers';
const url = 'https://data.illinois.gov/resource/pcfi-rsxu.json';
const fields = [
  'declaration_id',
  'status',
  'document_number',
  'date_recorded',
  'full_address',
  'line_1_street',
  'line_1_city',
  'line_1_zip_code',
  'line_1_county',
  'line_1_primary_pin',
  'line_1_split_parcel',
  'line_2_total_parcels',
  'line_3_additional_pins',
  'line_4_instrument_date',
  'line_5_instrument_type',
  'line_10c_transfer_of_100',
  'line_10g_short_sale',
  'line_10h_bank_reo',
  'line_10j_seller_buyer_is',
  'line_11_full_consideration',
  'line_12a_total_personal',
  'line_12b_mobile_home_included',
  'line_13_net_consideration',
  'line_14_amount_of_other',
];
const query = (id) => ({
  $select: [fields.join(',')],
  line_1_county: ['Madison'],
  line_1_primary_pin: [id],
  $order: ['line_4_instrument_date DESC,date_recorded DESC,declaration_id DESC'],
  $limit: ['101'],
});
function validResponse(data, id) {
  return (
    Array.isArray(data) &&
    data.length < 101 &&
    data.every(
      (r) =>
        r?.line_1_primary_pin === id &&
        r.line_1_county === 'Madison' &&
        Object.keys(r).every((k) => fields.includes(k)),
    )
  );
}
const clean = (v) => (typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, ' ') : '');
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
function address(number, pre, street, type, post, unit, city, zip) {
  const invalid =
    /\b(?:UNKNOWN|UNK|NONE|NULL|VACANT|UNASSIGNED|NO ADDRESS|UNNAMED|TBD|NOT AVAILABLE|WITHHELD|REDACTED|MISSING|PO BOX|P O BOX|UNAVAILABLE|NA)\b/;
  const code = /^(62\d{3})(?:-?(\d{4}))?$/.exec(zip);
  if (
    !code ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    invalid.test(city) ||
    invalid.test(street) ||
    !/^0*[1-9]\d*[A-Z]?(?: 1\/2)?$/.test(number) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    (type && !suffix(type)) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|REAR|FLOOR|AND|OR)\b/.test(street)
  )
    return null;
  const route = /^(?:(?:STATE|IL|US|COUNTY) )?(?:ROUTE|RTE|HWY|HIGHWAY|ROAD) (\d+[A-Z]?)$/.exec(
    street,
  );
  if (!route && /\b\d+\b/.test(street)) return null;
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix(type) ?? null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: route?.[1] ?? null,
    city_name: city,
    county_name: 'Madison',
    state_code: 'IL',
    country_code: 'US',
    postal_code: code[1],
    plus_four_postal_code: code[2] && code[2] !== '0000' ? code[2] : null,
  };
}
async function publish(ctx, request, id, site) {
  const source = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to });
  async function entity(type, data, index = '') {
    const name = type + index;
    await ctx.writeJson(name, data);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  await ctx.writeJson(source, request);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents[capture],
  );
  await entity('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  });
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      section: null,
      range: null,
      township: null,
      block: null,
      lot: null,
    }),
  );
  return { entity, link };
}
export async function handler(ctx) {
  const list = ctx.input?.captures?.captures;
  if (!Array.isArray(list) || list.length !== 1 || list[0]?.name !== capture)
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.[capture]) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const request = list[0].request;
  const q = request?.multiValueQueryString;
  const id = requestPin(q);
  if (
    !validPin(id) ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url'
  )
    return ctx.reject('INVALID_REQUEST');
  const archiveId = ctx.input.captures.request_identifier;
  if (archiveId != null && archiveId !== id) return ctx.reject('CONFLICTING_REQUEST_ID');
  const expected = query(id);
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    return ctx.reject('INVALID_QUERY');
  const raw = await ctx.readCapture(capture);
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_JSON');
    throw error;
  }
  if (!validResponse(data, id)) return ctx.reject('INVALID_PARCEL_RESPONSE');
  return transform(ctx, request, id, data);
}
const requestPin = (q) => q?.line_1_primary_pin?.[0];
function situs(row) {
  const street = clean(row.line_1_street),
    city = clean(row.line_1_city),
    zip = clean(row.line_1_zip_code);
  if (clean(row.full_address) !== street + ' ' + city + ', IL ' + zip) return null;
  const line =
    /^(\d+[A-Z]?(?: 1\/2)?) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      street,
    );
  if (!line) return null;
  const parts = line[2].replaceAll('.', '').split(' ');
  const pre = parts.length > 2 && direction.test(parts[0]) ? parts.shift() : '';
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : '';
  const type = parts.length > 1 && suffix(parts.at(-1)) ? parts.pop() : '';
  if (!type && !/\b(?:ROUTE|RTE|HWY|HIGHWAY|ROAD) \d+[A-Z]?$/.test(parts.join(' '))) return null;
  return address(line[1], pre, parts.join(' '), type, post, line[3], city, zip);
}
function date(value) {
  if (typeof value !== 'string' || !/^(?:19|20)\d{2}-\d\d-\d\dT00:00:00\.000$/.test(value))
    return null;
  const day = value.slice(0, 10),
    time = Date.parse(day);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? day : null;
}
// Report only reconciled real-property consideration for a whole, sole PIN.
function price(row) {
  if (
    row.line_2_total_parcels !== '1' ||
    row.line_3_additional_pins !== false ||
    row.line_1_split_parcel !== false ||
    row.line_10c_transfer_of_100 !== false ||
    row.line_12b_mobile_home_included !== false
  )
    return null;
  const amounts = [
    row.line_11_full_consideration,
    row.line_12a_total_personal,
    row.line_13_net_consideration,
    row.line_14_amount_of_other,
  ];
  if (!amounts.every((x) => typeof x === 'string' && /^\d{1,12}(?:\.\d{1,2})?$/.test(x)))
    return null;
  const [full, personal, net, other] = amounts.map((x) => Math.round(Number(x) * 100));
  return net > 0 && full - personal === net && other === 0 ? net / 100 : null;
}
async function transform(ctx, request, id, rows) {
  if (!rows.length) return ctx.skip('NO_PRIMARY_PIN_DECLARATIONS');
  const docs = new Set(),
    declarations = new Set(),
    sales = [];
  let site;
  for (const [i, r] of rows.entries()) {
    const day = date(r.line_4_instrument_date),
      recorded = date(r.date_recorded);
    if (
      r.status !== 'Deed Recorded' ||
      typeof r.document_number !== 'string' ||
      !/^[A-Z0-9-]+$/.test(r.document_number) ||
      typeof r.declaration_id !== 'string' ||
      !/^\d+$/.test(r.declaration_id) ||
      !day ||
      !recorded ||
      recorded < day ||
      !/^[A-Z][A-Z '()-]+$/i.test(clean(r.line_5_instrument_type))
    )
      return ctx.reject('INVALID_DECLARATION');
    if (docs.has(r.document_number) || declarations.has(r.declaration_id))
      return ctx.reject('DUPLICATE_TRANSFER');
    docs.add(r.document_number);
    declarations.add(r.declaration_id);
    const current = situs(r);
    if (!current) return ctx.reject('INVALID_SITUS');
    if (site && JSON.stringify(site) !== JSON.stringify(current))
      return ctx.reject('CONFLICTING_SITUS');
    site = current;
    const sale = { ownership_transfer_date: day };
    const amount = price(r);
    if (amount !== null) sale.purchase_price_amount = amount;
    const types = [
      r.line_10g_short_sale === true && 'ShortSale',
      r.line_10h_bank_reo === true && 'ReoPostForeclosureSale',
      r.line_10j_seller_buyer_is === true && 'RelocationSale',
    ].filter(Boolean);
    if (types.length === 1) sale.sale_type = types[0];
    sales.push({ i, r, sale, recorded });
  }
  sales.sort(
    (a, b) =>
      b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date) ||
      b.recorded.localeCompare(a.recorded) ||
      b.r.declaration_id.localeCompare(a.r.declaration_id),
  );
  const trace = (i, key, entity, field) => ctx.map(capture, [i, key], { entity, field });
  for (const { i } of sales) {
    trace(i, 'line_1_primary_pin', 'property', 'parcel_identifier');
    for (const field of [
      'street_name',
      'street_number',
      'street_pre_directional_text',
      'street_post_directional_text',
      'street_suffix_type',
      'unit_identifier',
      'route_number',
    ])
      if (site[field]) trace(i, 'line_1_street', 'normalized_address', field);
    for (const [key, field] of [
      ['line_1_city', 'city_name'],
      ['line_1_zip_code', 'postal_code'],
      ['line_1_county', 'county_name'],
      ['full_address', 'state_code'],
    ])
      trace(i, key, 'normalized_address', field);
    if (site.plus_four_postal_code)
      trace(i, 'line_1_zip_code', 'normalized_address', 'plus_four_postal_code');
  }
  const { entity, link } = await publish(ctx, request, id, site);
  for (const [index, { i, r, sale, recorded }] of sales.entries()) {
    const key = '_' + (index + 1);
    trace(i, 'line_4_instrument_date', 'sales_history' + key, 'ownership_transfer_date');
    if (sale.purchase_price_amount)
      trace(i, 'line_13_net_consideration', 'sales_history' + key, 'purchase_price_amount');
    if (sale.sale_type)
      for (const flag of ['line_10g_short_sale', 'line_10h_bank_reo', 'line_10j_seller_buyer_is'])
        if (r[flag] === true) trace(i, flag, 'sales_history' + key, 'sale_type');
    for (const k of [
      'declaration_id',
      'document_number',
      'date_recorded',
      'line_5_instrument_type',
    ])
      trace(i, k, 'file' + key, 'name');
    const history = await entity('sales_history', sale, key);
    const file = await entity(
      'file',
      {
        name:
          'Illinois Department of Revenue PTAX-203 ' +
          r.declaration_id +
          ' • ' +
          r.line_5_instrument_type +
          ' ' +
          r.document_number +
          ' recorded ' +
          recorded,
        original_url:
          'https://data.illinois.gov/Government-and-Public-Employees/View-of-PTAX-203/pcfi-rsxu',
      },
      key,
    );
    await link('property_has_file', 'property', file);
    // Sales History permits only one primary sale and sale-file edge. All
    // transfers retain their individual source relationships and file entries.
    if (index === 0) {
      await link('property_has_sales_history', 'property', history);
      await link('sales_history_has_file', history, file);
    }
  }
}
