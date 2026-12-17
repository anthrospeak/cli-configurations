import { load } from 'cheerio';

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const parcel = JSON.parse(await readCapture('parcel')).features[0].attributes;
  const $ = load(await readCapture('appraiser'));
  const field = (label) =>
    $('td.property_field')
      .filter((_, el) => $(el).text().trim() === label)
      .next()
      .text()
      .trim();
  const id = field('Parcel Number:').replace(/-/g, '');
  const expected = input.captures.request_identifier ?? input.parcel?.parcel_identifier;
  if (
    !id ||
    parcel.ParcelNumber !== id ||
    field('Alternate Key:') !== parcel.AltKey ||
    (expected && expected.replace(/-/g, '').toUpperCase() !== id)
  ) {
    throw Error('Lake GIS and appraiser parcel identifiers must match');
  }
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const request = input.captures.captures.find((c) => c.name === name)?.request;
    if (!request) throw Error('Missing source request for ' + name);
    const stem = 'source_http_request_' + name;
    await writeJson(stem, request);
    const document = input.capture_documents?.[name];
    if (document) await link('source_http_request_has_source_document', stem, document);
    return stem;
  }

  const gis = await source('parcel');
  const appraiser = await source('appraiser');
  const property = {
    parcel_identifier: id,
    property_legal_description_text: field('Property Description:') || null,
    property_type: 'LandParcel',
  };
  if (parcel.Vacant === 'Yes') property.build_status = 'VacantLand';
  if (parcel.Vacant === 'No') property.build_status = 'Improved';
  if (parcel.SubdivisionName) property.subdivision = parcel.SubdivisionName;
  if (/^\d{4}$/.test(parcel.YearBuilt) && Number(parcel.YearBuilt) > 0) {
    property.property_structure_built_year = Number(parcel.YearBuilt);
  }
  if (/^(SINGLE FAMILY|MULTI FAMILY|RESIDENTIAL)\b/i.test(parcel.LandUseDescription)) {
    property.property_usage_type = 'Residential';
  }
  if (
    /^SINGLE FAMILY\b/i.test(parcel.LandUseDescription) &&
    parcel.Vacant === 'No' &&
    $('.property_building').length === 1
  )
    property.number_of_units = 1;
  await writeJson('property', property);
  await link('property_has_source_http_request', 'property', gis);
  await link('property_has_source_http_request', 'property', appraiser);

  // Use the situs address. The mailing address may be in another state.
  const situs = $('td.property_field')
    .filter((_, el) => $(el).text().trim() === 'Property Location:')
    .next();
  const parts = (situs.html() || '')
    .split(/<br\s*\/?>/i)
    .map((line) => load(line).text().trim().toUpperCase());
  const city = parts[1]?.match(/^([A-Z '\-]+?)\s+FL,?\s*(\d{5})?(?:-(\d{4}))?/);
  const tokens = (parts[0] || '').split(/\s+/);
  const number = /^\d+[A-Z]?(?:-\d+)?$/.test(tokens[0]) ? tokens.shift() : null;
  const unitAt = tokens.findIndex((t) => ['UNIT', 'APT', 'STE', '#'].includes(t));
  const unit = unitAt > 0 ? tokens.splice(unitAt).slice(1).join(' ') : null;
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/;
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const post = tokens.length > 1 && dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Pt Rd Sq St Ter Trl Way Path Run Cv Aly Bnd Xing Lndg Trce Pass Cres Rdg Gln Walk Vw Grv Holw Plz'.split(
      ' ',
    );
  const suffix = suffixes.find((s) => tokens.length > 1 && s.toUpperCase() === tokens.at(-1));
  if (suffix) tokens.pop();
  const name = tokens.some((t) => dir.test(t)) ? null : tokens.join(' ').trim();
  await writeJson('normalized_address', {
    country_code: 'US',
    state_code: 'FL',
    county_name: 'Lake',
    city_name: city?.[1] || null,
    postal_code: city?.[2] || null,
    plus_four_postal_code: city?.[3] || null,
    street_number: number,
    street_name: name && name !== '--' ? name : null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit || null,
    route_number: null,
  });
  await link('normalized_address_has_source_http_request', 'normalized_address', appraiser);
  await link('property_has_address', 'property', 'normalized_address');
  const legal = property.property_legal_description_text || '';
  const lot = legal.match(/\bLOT\s+([A-Z0-9-]+)(?=\s+(?:BLK|BLOCK|PB|OR[B]?)\b|,|$)/i);
  const block = legal.match(/\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)\b/i);
  await writeJson('location', {
    township: parcel.Township || null,
    range: parcel.Range || null,
    section: parcel.Section || null,
    block: block?.[1] || null,
    ...(lot ? { lot: lot[1] } : {}),
  });
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', gis);
  if (lot || block) await link('location_has_source_http_request', 'location', appraiser);

  await writeJson('file', {
    name: 'Lake County Property Appraiser record card',
    original_url: 'https://www.lakecopropappr.com/property-details.aspx?AltKey=' + parcel.AltKey,
  });
  await link('property_has_file', 'property', 'file');
  await link('file_has_source_http_request', 'file', appraiser);

  const rows = $('#cphMain_gvSalesHistory tr').toArray();
  let count = 0;
  let latest;
  for (const row of rows) {
    const cells = $(row)
      .find('td')
      .toArray()
      .map((td) => $(td).text().trim());
    if (!cells.length) continue;
    const match = cells[1]?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!match || cells.length !== 6) throw Error('Unexpected Lake sale date or columns');
    const date = [match[3], match[1].padStart(2, '0'), match[2].padStart(2, '0')].join('-');
    const sale = { ownership_transfer_date: date };
    const price = cells[5].replace(/[$,]/g, '');
    if (/^\d+(?:\.\d+)?$/.test(price)) sale.purchase_price_amount = Number(price);
    const name = 'sales_history_' + ++count;
    await writeJson(name, sale);
    // A book/page is an instrument identifier even when several transfers
    // have the same date and consideration.
    const ref = cells[0].match(/^(\d+)\s*\/\s*(\d+)$/);
    const href = $(row).find('a').first().attr('href');
    const url = href?.match(
      /^https:\/\/officialrecords\.lakecountyclerk\.org\/Details\/GetDocumentByBookPage\/O\/(\d+)\/(\d+)$/i,
    );
    const file = ref && url && ref[1] === url[1] && ref[2] === url[2] ? 'file_' + count : null;
    if (file) {
      await writeJson(file, { name: cells[2] + ' ' + cells[0], original_url: href });
      await link('file_has_source_http_request', file, appraiser);
    }
    if (!latest || latest.date < date)
      latest = {
        date,
        name,
        file,
      };
    await link('sales_history_has_source_http_request', name, appraiser);
  }
  if (!latest) throw Error('No sales on Lake appraiser record');
  if (latest.file) await link('sales_history_has_file', latest.name, latest.file);
  // Only one direct property link is allowed. Every sale retains the shared record card.
  await link('property_has_sales_history', 'property', latest.name);
}
