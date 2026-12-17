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

  const $ = cheerio.load(await readCapture('parcel'));
  const id = $('#lblParcelID').text().trim();
  const capture = input.captures.captures.find(item => item.name === 'parcel');
  if (!id || id !== capture.request.multiValueQueryString.parcel[0] ||
      (input.parcel && input.parcel.parcel_identifier !== id)) throw Error('Parcel identity mismatch');
  const request = await source('parcel');

  const property = { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null };
  const legal = input.captures.captures.some(item => item.name === 'legal');
  if (legal) {
    const page = cheerio.load(await readCapture('legal'));
    if (page('#ContentPlaceHolder1_prettyParcel').text().trim() !== id) throw Error('Legal parcel mismatch');
    property.property_legal_description_text = page('#ContentPlaceHolder1_legalDesc').text().trim() || null;
  } else {
    const text = $('#lblLegalDescription').text().trim();
    if (text && !text.endsWith('[...]')) property.property_legal_description_text = text;
  }

  const use = $('#lblDORClass').text().trim();
  if (/^00[1-8]\d{2}-/.test(use)) property.property_usage_type = 'Residential';
  if (/^00200-/.test(use)) property.structure_form = 'MobileHome';
  const zones = new Set();
  $('#tblLandLines tbody tr').each((_, row) => {
    const zone = $(row).children('td').eq(3).text().trim();
    if (zone) zones.add(zone);
  });
  if (zones.size) property.zoning = [...zones].join(', ');

  // A multi-card parcel's first building does not represent the whole property.
  if ($('#lblTotalCards').text().trim() === '1') {
    const year = $('#lblBuildingYearBuilt').text().trim();
    if (/^[12]\d{3}$/.test(year)) {
      property.property_structure_built_year = Number(year);
      property.build_status = 'Improved';
    }
    let living = 0;
    $('#tblSubLines tbody tr').each((_, row) => {
      const cells = $(row).children('td');
      if (cells.eq(1).text().trim() === 'LIVING AREA') living += Number(cells.eq(2).text().replace(/,/g, ''));
    });
    if (Number.isFinite(living) && living >= 10) property.livable_floor_area = String(living);
  }

  await writeJson('property', property);
  await writeJson('parcel', { parcel_identifier: id });
  await link('property_has_parcel', 'property', 'parcel');
  await link('property_has_source_http_request', 'property', request);

  // The appraiser lists situs addresses first, separate from the mailing address.
  const line = $('#lblPhysicalAddress').html()?.split(/<br\s*\/?\s*>/i)[0] || '';
  const physical = cheerio.load(line).text().replace(/\s+/g, ' ').trim().toUpperCase();
  const [street, ...place] = physical.split(/,\s*/);
  await writeJson('normalized_address', address(street, place.join(' ')));
  await link('property_has_address', 'property', 'normalized_address');
  await link('normalized_address_has_source_http_request', 'normalized_address', request);

  const [section, township, range] = id.split('-');
  await writeJson('location', { section, township: township + 'S', range: range + 'E', block: null });
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', request);

  await link('parcel_has_source_http_request', 'parcel', request);
  if (legal) await link('property_has_source_http_request', 'property', await source('legal'));

  const acres = $('#lblAcres').text().trim().replace(/,/g, '');
  if (/^\d+(?:\.\d+)?$/.test(acres) && Number(acres) > 0) {
    await writeJson('lot', {
      lot_size_acre: Number(acres), lot_area_sqft: Math.round(Number(acres) * 43560),
      lot_type: null, lot_length_feet: null, lot_width_feet: null, landscaping_features: null,
      view: null, fencing_type: null, fence_height: null, fence_length: null,
      driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    });
    await link('property_has_lot', 'property', 'lot');
    await link('lot_has_source_http_request', 'lot', request);
  }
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
