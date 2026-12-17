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

function valuation($) {
  const field = (k) => clean($('#ucParcelValue_lbl' + k).text());
  const title = field('ValueTitle').match(/^(\d{4}) Appraised Value$/);
  if (!title) return null;
  const value = {
    tax_year: Number(title[1]),
    property_market_value_amount: amount(field('ApprTotal')),
    property_land_amount: amount(field('ApprLand')),
    property_building_amount: amount(field('ApprBuilding')),
    property_assessed_value_amount: amount(field('AssdTotal')),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (
    value.property_market_value_amount !==
    value.property_land_amount + value.property_building_amount
  )
    throw Error('Appraisal components disagree');
  return value;
}

function authorityCategory(name) {
  if (name === 'Arapahoe County') return 'County';
  if (/^City Of /i.test(name)) return 'Municipal';
  if (/School/i.test(name)) return 'School District';
  if (/Library/i.test(name)) return 'Library District';
  if (/Fire/i.test(name)) return 'Fire District';
  if (/Water|\bWat\b/i.test(name)) return 'Water District';
  if (/Transportation/i.test(name)) return 'Transit Authority';
  if (/Metro Dist|Drainage|Drnge|Conservation Dis/i.test(name)) return 'Special District';
  return null;
}
export async function handler(args) {
  const c = await context(args);
  const { entity, link, request, readCapture, id, pin, city, site, $ } = c;
  await property(c);
  const years = new Map();
  for (const key of ['bill', 'prior']) {
    const html = cheerio.load(await readCapture(key));
    const field = (k) => clean(html('#ContentPlaceHolder1_lbl' + k).text());
    const title = field('Payable').match(/^Property Taxes for (\d{4}) Payable (\d{4})$/);
    if (
      !title ||
      +title[2] !== +title[1] + 1 ||
      request(key).multiValueQueryString.PIN[0] !== pin ||
      field('PIN') !== pin ||
      field('AIN') !== id ||
      (key === 'bill' && (street(field('Address')) !== site || upper(field('City')) !== city))
    )
      throw Error('Treasurer parcel or year mismatch');
    // Use assessed tax before separate fees, payments, interest or assessments.
    const tax = {
      tax_year: +title[1],
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      yearly_tax_amount: amount(field('OrigTaxAmt')),
      millage_rate: Number(
        (1000 * amount(field(key === 'bill' ? 'Milllevy' : 'TaxRate'))).toFixed(6),
      ),
    };
    if (key === 'bill') {
      tax.property_taxable_value_amount = amount(field('TaxableValue'));
      if (field('TaxableSchoolValue'))
        tax.school_taxable_value_amount = amount(field('TaxableSchoolValue'));
    }
    years.set(tax.tax_year, { tax, keys: [key] });
  }
  const [bill, prior] = years.values();
  if (!prior || prior.tax.tax_year !== bill.tax.tax_year - 1)
    throw Error('Nonconsecutive tax bills');
  const levy = cheerio.load(await readCapture('levy'));
  const auth = request('levy').multiValueQueryString;
  const href = $('a[href*="Levy.aspx?"]').attr('href')?.trim();
  const year = bill.tax.tax_year;
  if (
    href !== './Levy.aspx?id=' + auth.id[0] + '&auth=' + auth.auth[0] ||
    clean(levy('#lblTitle').text()) !== year + ' Tax Levies for Taxing Authority ' + auth.auth[0] ||
    amount($('#ucParcelValue_lnkLevy').text()) !== bill.tax.millage_rate ||
    !clean($('#ucParcelValue_lblLevyTitle').text()).startsWith(year + ' ')
  )
    throw Error('Levy schedule mismatch');
  let sum = 0,
    total = null,
    county;
  const seen = new Set();
  const rows = [];
  levy('tr').each((_, tr) => {
    const cells = [];
    levy(tr)
      .children('td')
      .each((_, td) => cells.push(clean(levy(td).text())));
    if (cells.length === 3 && cells[2]) rows.push(cells);
  });
  for (const [code, name, rate] of rows) {
    if (name === 'Total:') {
      total = amount(rate);
      continue;
    }
    if (!/^\d+$/.test(code)) {
      if (/^[\d.]+$/.test(rate)) throw Error('Unidentified taxing authority');
      continue;
    }
    if (seen.has(code) || !name) throw Error('Ambiguous taxing authority');
    seen.add(code);
    sum += amount(rate);
    const key = 'tax_authority_' + code,
      category = authorityCategory(name);
    await entity(
      'tax_authority',
      key,
      { authority_name: name, authority_account_identifier: code, authority_category: category },
      'levy',
    );
    if (category === 'County') county = key;
  }
  if (!county || Math.abs(sum - total) > 0.00001 || total !== bill.tax.millage_rate)
    throw Error('Levy totals disagree');
  bill.keys.push('levy');
  // Only the county can be directly linked by the singular authority edges.
  await link('property_has_tax_authority', 'property', county);
  const assessed = valuation($);
  if (assessed) {
    const existing = years.get(assessed.tax_year);
    if (existing) {
      Object.assign(existing.tax, assessed);
      existing.keys.push('card');
    } else years.set(assessed.tax_year, { tax: assessed, keys: ['card'] });
  }
  for (const [yr, { tax, keys }] of years) {
    const key = 'tax_' + yr;
    await entity('tax', key, tax, ...keys);
    await link('property_has_tax', 'property', key);
    if (yr === year) await link('tax_has_authority', key, county);
    const src = keys[0];
    const file = 'file_' + yr;
    const url = request(src).url + (src === 'card' ? '?PPINum=' + id : '?PIN=' + pin);
    await entity(
      'file',
      file,
      {
        name: 'Arapahoe County ' + (src === 'card' ? 'valuation ' : 'tax detail ') + yr,
        original_url: url,
      },
      src,
    );
    await link('property_has_file', 'property', file);
    await link('tax_has_file', key, file);
  }
}
