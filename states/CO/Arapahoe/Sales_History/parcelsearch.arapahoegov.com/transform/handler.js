import * as cheerio from 'cheerio';
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => clean(v).toUpperCase();
const street = (v) => upper(v).replace(/ (?:STE |UNIT |APT |#\s*)/, ' #');
function address(site, city, zip, state = 'CO', county = 'Arapahoe') {
  const parts = street(site).split(' ');
  const number = parts.shift();
  const unit = parts.at(-1)?.startsWith('#') ? parts.pop().slice(1) : null;
  const dir = /^(?:N|E|S|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts.at(-1)) ? parts.pop() : null;
  const suffix =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres'
      .split(' ')
      .find((x) => x.toUpperCase() === parts.at(-1));
  if (suffix) parts.pop();
  const postal = clean(zip).match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !city ||
    !parts.length ||
    parts.some((v) => dir.test(v) || v.includes('#')) ||
    !postal
  )
    throw Error('Ambiguous street address');
  return {
    country_code: 'US',
    state_code: state,
    ...(county ? { county_name: county } : {}),
    city_name: upper(city),
    postal_code: postal[1],
    plus_four_postal_code: postal[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  };
}
function date(s) {
  const m = clean(s).match(/^(\d\d)[\/-](\d\d)[\/-](\d{4})$/);
  if (!m) throw Error('Invalid date');
  const iso = [m[3], m[1], m[2]].join('-');
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid calendar date');
  return iso;
}
function amount(s) {
  const v = clean(s).replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(v)) throw Error('Unexpected number ' + s);
  return Number(v);
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const requests = new Map();
  let seq = 0;
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + ++seq });
  }
  for (const c of captures) {
    if (requests.has(c.name)) throw Error('Duplicate source');
    const key = 'source_http_request_' + requests.size;
    await writeJson(key, c.request);
    requests.set(c.name, key);
  }
  async function entity(type, name, data, ...keys) {
    await writeJson(name, data);
    for (const key of keys) {
      if (!requests.has(key)) throw Error('Missing source ' + key);
      await link(type + '_has_source_http_request', name, requests.get(key));
    }
  }
  const request = (key) => captures.find((c) => c.name === key)?.request;
  const $ = cheerio.load(await readCapture('card'));
  const field = (k) => clean($('#ucParcelHeader_lbl' + k + 'Txt').text());
  const id = field('Ain'),
    pin = field('Pin'),
    site = street(field('SitusAddress')),
    city = upper(field('SitusCity')),
    legal = field('LegalDesc');
  const gis = JSON.parse(await readCapture('gis'));
  const feature = gis.features?.[0],
    row = feature?.attributes;
  if (
    !/^\d{4}-\d{2}-\d-\d{2}-\d{3}$/.test(id) ||
    !/^03\d{7}$/.test(pin) ||
    request('card')?.url !== 'https://parcelsearch.arapahoegov.com/PPINum.aspx' ||
    request('card').multiValueQueryString?.PPINum?.[0] !== id ||
    request('gis')?.url !==
      'https://gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0/query' ||
    request('gis').multiValueQueryString?.where?.[0] !==
      "countyFips='005' AND UPPER(situsAdd)='" +
        upper(field('SitusAddress')).replace(/'/g, "''") +
        "'" ||
    [input.parcel?.parcel_identifier, input.parcel_id, input.captures.request_identifier].some(
      (v) => v != null && v !== id,
    ) ||
    gis.error ||
    gis.exceededTransferLimit ||
    gis.features?.length !== 1 ||
    row?.countyFips !== '005' ||
    row.parcel_id !== id ||
    street(row.situsAdd) !== site ||
    upper(row.sitAddCty) !== city
  )
    throw Error('Parcel or situs mismatch');
  const normalized = address(site, city, row.sitAddZip);
  await entity('normalized_address', 'normalized_address', normalized, 'card', 'gis');
  return {
    $,
    field,
    id,
    pin,
    site,
    city,
    legal,
    row,
    feature,
    normalized,
    entity,
    link,
    request,
    readCapture,
    captures,
    requests,
  };
}

function table($, selector) {
  const rows = [];
  $(selector)
    .first()
    .closest('table')
    .find('tr')
    .each((_, tr) => {
      const cells = [];
      $(tr)
        .children('td')
        .each((_, td) => cells.push(clean($(td).text())));
      if (cells.some(Boolean)) rows.push(cells);
    });
  return rows;
}
async function property(c) {
  const { $, row, legal, field, link, entity, id } = c;
  const buildings = [];
  for (const [_, number, key, value] of table($, '[id*="rptrResdBuild_lblQualityGradeTitle_"]')) {
    if (number) buildings.push({ number: amount(number) });
    if (key && buildings.length) buildings.at(-1)[key] = value;
  }
  const data = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  };
  if (row.subName) data.subdivision = clean(row.subName);
  if (row.zoningCode) data.zoning = clean(row.zoningCode);
  if (field('OwnershipType') === 'Fee Simple Ownership') data.ownership_estate_type = 'FeeSimple';
  if (row.landUseDsc === 'Single Family') data.property_usage_type = 'Residential';
  if (buildings.length) data.build_status = 'Improved';
  if (buildings.length === 1 && /^\d{4}$/.test(buildings[0]['Year Built']))
    data.property_structure_built_year = Number(buildings[0]['Year Built']);
  await entity('property', 'property', data, 'card', 'gis');

  await link('property_has_address', 'property', 'normalized_address');
  await entity(
    'location',
    'location',
    {
      lot: legal.match(/^LOT (\w+)\b/i)?.[1] ?? null,
      block: legal.match(/\bBL(?:OC)?K (\w+)\b/i)?.[1] ?? null,
      township: null,
      range: null,
      section: null,
    },
    'card',
  );
  await link('property_has_location', 'property', 'location');
  return buildings;
}

function transfers($) {
  const records = [];
  for (const cells of table($, '#ucParcelSale_rptrSale_lblBookPageTitle').slice(1)) {
    if (cells.length !== 5) throw Error('Unexpected transfer row');
    const [, ref, day, price] = cells;
    const parts = ref.match(/^([A-Z0-9]+) (\d+)(?: \*Multi Sched)?$/i);
    if (!parts) throw Error('Unexpected assessor book/page');
    const sale = { ownership_transfer_date: date(day) };
    // A multi-schedule transaction has no parcel-specific price.
    if (price && !/Multi Sched/i.test(ref)) sale.purchase_price_amount = amount(price);
    const deed = { book: parts[1], page: parts[2] };
    if (/^[A-Z]\d{3}$/.test(deed.book) && /^\d{4}$/.test(deed.page))
      deed.instrument_number = deed.book + deed.page;
    records.push({ sale, deed });
  }
  return records.sort((a, b) =>
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date),
  );
}

export async function handler(args) {
  const c = await context(args);
  const { entity, link, id, $, request } = c;
  await property(c);
  const sales = transfers($);
  if (!sales.length) throw Error('No assessor transfers');
  await entity(
    'file',
    'file',
    {
      name: 'Arapahoe County assessor transfer history',
      original_url: request('card').url + '?PPINum=' + id,
    },
    'card',
  );
  await link('property_has_file', 'property', 'file');
  // The Sales History schema has one direct property edge. County also
  // attaches every sale and its deed, preserving the complete chain there.
  for (const [i, { sale }] of sales.entries()) {
    const key = 'sales_history_' + i;
    await entity('sales_history', key, sale, 'card');
    if (i === 0) {
      await link('property_has_sales_history', 'property', key);
      await link('sales_history_has_file', key, 'file');
    }
  }
}
