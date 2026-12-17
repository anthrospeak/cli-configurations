import * as cheerio from 'cheerio';

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const capture = input.captures.captures.find(item => item.name === name);
    const stem = 'source_http_request_' + name.replace(/-/g, '_');
    await writeJson(stem, capture.request);
    const document = input.capture_documents?.[name];
    if (document) await link('source_http_request_has_source_document', stem, document);
    return stem;
  }

  const $ = cheerio.load(await readCapture('history'));
  const id = $('#ContentPlaceHolder1_lblParcelID').text().trim();
  const capture = input.captures.captures.find(item => item.name === 'history');
  if (!id || capture.request.multiValueQueryString.parcel[0] !== id ||
      (input.parcel && input.parcel.parcel_identifier !== id)) throw Error('Assessment parcel mismatch');
  const history = await source('history');
  const request = await source('parcel');
  await writeJson('property', { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null });
  await link('property_has_source_http_request', 'property', request);

  // The appraiser lists situs addresses first, separate from the mailing address.
  const card = cheerio.load(await readCapture('parcel'));
  if (card('#lblParcelID').text().trim() !== id) throw Error('Assessment card mismatch');
  const line = card('#lblPhysicalAddress').html()?.split(/<br\s*\/?\s*>/i)[0] || '';
  const physical = cheerio.load(line).text().replace(/\s+/g, ' ').trim().toUpperCase();
  const [street, ...place] = physical.split(/,\s*/);
  await writeJson('normalized_address', address(street, place.join(' ')));
  await link('property_has_address', 'property', 'normalized_address');
  await link('normalized_address_has_source_http_request', 'normalized_address', request);

  const [section, township, range] = id.split('-');
  await writeJson('location', { section, township: township + 'S', range: range + 'E', block: null });
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', request);

  await writeJson('file', {
    name: 'Pasco County certified assessment history', original_url: 'https://search.pascopa.com/assessment-history.aspx?parcel=' + id,
  });
  await link('property_has_file', 'property', 'file');
  await link('file_has_source_http_request', 'file', history);


  function money(text) {
    const n = text.replace(/[$,]/g, '').trim();
    return /^\d+(?:\.\d+)?$/.test(n) ? Number(n) : undefined;
  }

  let count = 0;
  for (const row of $('#tblHistory tr.table-secondary').toArray()) {
    const cells = $(row).children('td');
    const year = cells.eq(1).text().trim();
    if (!/^\d{4}$/.test(year) || !/^\d{2}-\d{2}-\d{4}$/.test(cells.eq(2).text().trim())) continue;
    const value = money(cells.eq(3).text());
    if (value === undefined) throw Error('Missing certified value for ' + year);
    const tax = {
      tax_year: Number(year), property_market_value_amount: value,
      property_building_amount: money(cells.eq(4).text()) ?? null,
      property_land_amount: money(cells.eq(5).text()) ?? null,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null,
    };
    $('#details-' + year + ' tbody tr').each((_, tr) => {
      const tds = $(tr).children('td');
      const authority = tds.eq(0).text().trim();
      if (authority === 'COUNTY COMMISSION - OPERATING') {
        tax.property_assessed_value_amount = money(tds.eq(1).text());
        tax.property_exemption_amount = money(tds.eq(2).text()) ?? null;
        tax.county_taxable_value_amount = money(tds.eq(3).text());
      }
      if (authority === 'SCHOOL - STATE LAW' || authority === 'COUNTY SCHOOL OPERATING ST LW') {
        tax.school_taxable_value_amount = money(tds.eq(3).text());
      }
    });
    const stem = 'tax_' + year;
    await writeJson(stem, tax);
    await link('property_has_tax', 'property', stem);
    await link('tax_has_source_http_request', stem, history);
    await link('tax_has_file', stem, 'file');
    count++;
  }
  if (!count) throw Error('No certified Pasco assessments');
}

function address(street, locality) {
  const place = /^([A-Z '\-]+?),?\s+FL\s+(\d{5})(?:-(\d{4}))?$/.exec(locality);
  if (!street || !place) throw Error('Missing or unsupported Pasco physical address');
  const tokens = street.split(' ');
  const number = /^\d+[A-Z]?(?:-\d+)?$/.test(tokens[0]) ? tokens.shift() : null;
  const direction = /^(?:N|E|S|W|NE|SE|NW|SW)$/;
  const pre = direction.test(tokens[0]) ? tokens.shift() : null;
  const post = direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null;
  const suffixes = {
    BOULEVARD: 'Blvd', DRIVE: 'Dr', STREET: 'St', AVENUE: 'Ave', ROAD: 'Rd', LANE: 'Ln',
    COURT: 'Ct', WAY: 'Way', TERRACE: 'Ter', PLACE: 'Pl', HIGHWAY: 'Hwy', CIRCLE: 'Cir',
    TRAIL: 'Trl', PARKWAY: 'Pkwy', LOOP: 'Loop', PATH: 'Path',
  };
  const suffix = tokens.length > 1 && suffixes[tokens[tokens.length - 1]];
  if (suffix) tokens.pop();
  if (!tokens.length) throw Error('No Pasco street name');
  return {
    street_number: number, street_name: tokens.join(' '), street_suffix_type: suffix || null,
    street_pre_directional_text: pre, street_post_directional_text: post,
    city_name: place[1], state_code: 'FL', county_name: 'Pasco', country_code: 'US',
    postal_code: place[2], plus_four_postal_code: place[3] || null, route_number: null, unit_identifier: null,
  };
}
