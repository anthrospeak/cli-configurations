// City of Reading, Property Taxes. Request every year for one Berks UPI.
// The portal stores Prop ID as a decimal. Keep the original string in the
// request, then verify the decimal spelling and district independently.
const facts = [
  'prop_id,tax_district,tax_unit,tax_unit_name,tax_year',
  'prop_des,prop_des_suffix,prop_des_dir,prop_des_st,to_address,condo_unit',
  'total_acreage,living_units,land_assess,bldg_assess,total_prop_assess',
  'market_value,lot_first,lot_last,grid_coord_n,grid_coord_w',
]
  .join(',')
  .split(',');
// The server groups on the original keys but returns only counts. Two
// groups in one year represent competing evidence even if the facts match.
const fields = [...facts, 'copies', 'billed', 'accounted'];
const valid = (id) =>
  typeof id === 'string' && /^(0[1-9]|1[0-9])\d{12}(?:\d{3})?$/.test(id);
function query(id) {
  return {
    method: 'GET',
    url: 'https://data.readingpa.gov/resource/t8ya-wnzc.json',
    multiValueQueryString: {
      prop_id: [id],
      $select: [
        facts.join(',') +
          ',count(prop_id) as copies,count(bill) as billed,count(acct_number) as accounted',
      ],
      $group: [facts.join(',') + ',bill,acct_number'],
      $order: ['tax_year'],
      $limit: ['101'],
    },
  };
}
function sameParcel(row, id) {
  return (
    row?.prop_id === id.replace(/^0/, '') &&
    row.tax_district === id.slice(0, 2).replace(/^0/, '') &&
    row.grid_coord_n === id.slice(2, 6) + '-' + id.slice(6, 8) &&
    row.grid_coord_w === id.slice(8, 10) + '-' + id.slice(10, 14) &&
    row.tax_unit === '1' &&
    row.tax_unit_name === 'READING & BERKS COUNTY' &&
    Object.entries(row).every(
      ([k, v]) => fields.includes(k) && typeof v === 'string',
    )
  );
}
function formEncode(value) {
  return encodeURIComponent(value)
    .replace(/%20/g, '+')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
}
function matches(req, id, url) {
  const expected = query(id);
  const q = req?.multiValueQueryString;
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
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    )
  )
    return false;
  return (
    url ===
    req.url +
      '?' +
      Object.entries(q)
        .map(([k, v]) => formEncode(k) + '=' + formEncode(v[0]))
        .join('&')
  );
}

const direction = /^(N|S|E|W|NE|NW|SE|SW)$/;
const suffixes =
  'St Rd Ave Ct Pl Blvd Aly Ter Dr Ln Cir Pkwy Way Sq Plz Pike Hwy Trl Walk Row'.split(
    ' ',
  );
function site(row) {
  const {
    prop_des: number,
    prop_des_suffix: suffix,
    prop_des_dir: pre,
    to_address: end,
    condo_unit: unit,
  } = row;
  const words = (row.prop_des_st || '').trim().toUpperCase().split(/\s+/);
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const type = suffixes.find((s) => s.toUpperCase() === words.at(-1));
  words.pop();
  const street = words.join(' ');
  if (
    !number ||
    !/^[1-9]\d*$/.test(number) ||
    !type ||
    (suffix != null && !/^[A-Z]$/.test(suffix)) ||
    (pre != null && !direction.test(pre)) ||
    (end != null &&
      (!/^[1-9]\d*$/.test(end) || suffix || Number(end) <= Number(number))) ||
    (unit != null && !/^[1-9]\d*$/.test(unit)) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    words.some((w) => direction.test(w)) ||
    /\b(BOX|PO|UNKNOWN|UNK|UNASSIGNED|UNNAMED|NO NAME|NONE|NULL|NA|VACANT|TBD|BLOCK|LOT|BLDG|APT|UNIT|STE|SUITE|AND|VARIOUS|UNAVAILABLE|NO ADDRESS)\b/.test(
      street,
    )
  )
    return null;
  return {
    street_number: number + (suffix || '') + (end ? '-' + end : ''),
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Berks',
    state_code: 'PA',
    country_code: 'US',
  };
}
const whole = (v) =>
  typeof v === 'string' && /^\d+$/.test(v) && Number.isSafeInteger(Number(v));
export async function handler(ctx) {
  const meta = ctx.input?.captures;
  if (!Array.isArray(meta?.captures) || !ctx.input?.capture_documents?.roll)
    return ctx.block('UNSUPPORTED_ARCHIVE');
  if (meta.captures.length !== 1 || meta.captures[0]?.name !== 'roll')
    return ctx.reject('INVALID_CAPTURE_SET');
  const req = meta.captures[0].request;
  const id =
    meta.request_identifier ?? req?.multiValueQueryString?.prop_id?.[0];
  if (
    !valid(id) ||
    !matches(req, id, meta.sourceUrl) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('ROLL_REQUEST_CONFLICT');
  const raw = await ctx.readCapture('roll');
  let rows;
  try {
    rows = JSON.parse(raw);
  } catch {
    return ctx.reject('MALFORMED_ROLL');
  }
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length >= 101 ||
    !rows.every((row) => sameParcel(row, id))
  )
    return ctx.reject('INVALID_ROLL');
  const years = new Map();
  let sourceRows = 0;
  for (const [index, row] of rows.entries()) {
    if (
      !/^\d{4}$/.test(row.tax_year || '') ||
      Number(row.tax_year) < 1000 ||
      !/^[1-9]\d{0,2}$/.test(row.copies || '') ||
      row.billed !== row.copies ||
      row.accounted !== row.copies
    )
      return ctx.reject('INVALID_ROLL_KEY');
    sourceRows += Number(row.copies);
    if (sourceRows >= 101) return ctx.reject('INVALID_ROLL');
    if (years.has(row.tax_year)) return ctx.reject('CONFLICTING_ANNUAL_ROWS');
    years.set(row.tax_year, { index, row });
  }
  const annual = [...years.values()].sort(
    (a, b) => Number(a.row.tax_year) - Number(b.row.tax_year),
  );
  const { index, row: latest } = annual.at(-1);
  if (rows.every((r) => !r.prop_des && !r.prop_des_st))
    return ctx.skip('NO_PROPERTY_SITE');
  const address = site(latest);
  if (
    !address ||
    rows.some((r) => JSON.stringify(site(r)) !== JSON.stringify(address))
  )
    return ctx.reject('AMBIGUOUS_PROPERTY_SITE');
  // The grid fields are UPI fragments, not geographic coordinates.
  // Location requires evidence. A missing or multi-lot entry is insufficient.
  const lot = latest.lot_first;
  if (
    !lot ||
    !/^(?!0+$)[0-9]+[A-Z]?$/.test(lot) ||
    (latest.lot_last && latest.lot_last !== lot)
  )
    return ctx.skip('NO_SINGLE_LOT');
  if (
    rows.some(
      (r) =>
        (r.lot_first && r.lot_first !== lot) ||
        (r.lot_last && r.lot_last !== lot),
    )
  )
    return ctx.reject('CONFLICTING_LOTS');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  if (latest.living_units != null) {
    if (!whole(latest.living_units)) return ctx.reject('INVALID_LIVING_UNITS');
    property.number_of_units = Number(latest.living_units);
  }
  let count = 0;
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + ++count });
  const trace = (i, k, entity, field) =>
    ctx.map('roll', [i, k], { entity, field });
  const source = 'source_http_request';
  async function put(type, value, key = type) {
    await ctx.writeJson(key, value);
    await link(type + '_has_source_http_request', key, source);
    return key;
  }
  async function writeSite() {
    await ctx.writeJson(source, req);
    await link(
      'source_http_request_has_source_document',
      source,
      ctx.input.capture_documents.roll,
    );
    trace(index, 'prop_id', 'property', 'parcel_identifier');
    if (property.number_of_units != null)
      trace(index, 'living_units', 'property', 'number_of_units');
    await put('property', property);
    for (const [key, field] of Object.entries({
      prop_des: 'street_number',
      prop_des_suffix: 'street_number',
      to_address: 'street_number',
      prop_des_dir: 'street_pre_directional_text',
      prop_des_st: 'street_name',
      condo_unit: 'unit_identifier',
    }))
      if (latest[key]) trace(index, key, 'normalized_address', field);
    trace(index, 'prop_des_st', 'normalized_address', 'street_suffix_type');
    if (address.street_post_directional_text)
      trace(
        index,
        'prop_des_st',
        'normalized_address',
        'street_post_directional_text',
      );
    await link(
      'property_has_address',
      'property',
      await put('normalized_address', address),
    );
    trace(index, 'lot_first', 'location', 'lot');
    await link(
      'property_has_location',
      'property',
      await put('location', {
        lot,
        township: null,
        range: null,
        section: null,
        block: null,
      }),
    );
    await link(
      'property_has_file',
      'property',
      await put('file', {
        name: 'Reading PA Property Taxes ' + id + '.json',
        original_url: meta.sourceUrl,
      }),
    );
  }
  const values = {
    total_prop_assess: 'property_assessed_value_amount',
    land_assess: 'property_land_amount',
    bldg_assess: 'property_building_amount',
    market_value: 'property_market_value_amount',
  };
  for (const { row } of annual) {
    if (
      !whole(row.total_prop_assess) ||
      Object.keys(values).some((k) => row[k] != null && !whole(row[k]))
    )
      return ctx.reject('INVALID_ASSESSMENT');
    const total = Number(row.total_prop_assess),
      land = Number(row.land_assess),
      building = Number(row.bldg_assess);
    if (
      land > total ||
      building > total ||
      (row.land_assess != null &&
        row.bldg_assess != null &&
        land + building !== total)
    )
      return ctx.reject('ASSESSMENT_SUM_CONFLICT');
  }
  await writeSite();
  // County and municipal levies alone do not establish total annual tax.
  for (const { row, index: i } of annual) {
    const key = 'tax_' + row.tax_year;
    const tax = {
      tax_year: Number(row.tax_year),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    trace(i, 'tax_year', key, 'tax_year');
    for (const [k, field] of Object.entries(values))
      if (row[k] != null) {
        tax[field] = Number(row[k]);
        trace(i, k, key, field);
      }
    await link('property_has_tax', 'property', await put('tax', tax, key));
    await link('tax_has_file', key, 'file');
  }
}
