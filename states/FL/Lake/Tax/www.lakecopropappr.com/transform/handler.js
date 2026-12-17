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
  await writeJson('location', {
    township: parcel.Township || null,
    range: parcel.Range || null,
    section: parcel.Section || null,
    block: null,
  });
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', gis);

  await writeJson('file', {
    name: 'Lake County Property Appraiser record card',
    original_url: 'https://www.lakecopropappr.com/property-details.aspx?AltKey=' + parcel.AltKey,
  });
  await link('property_has_file', 'property', 'file');
  await link('file_has_source_http_request', 'file', appraiser);

  const year = $('#estTaxes')
    .text()
    .match(/Values shown are\s+(\d{4})\b/i)?.[1];
  const rows = $('#cphMain_gvEstTax tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .find('td')
        .toArray()
        .map((td) => $(td).text().trim()),
    );
  const county = rows.find((row) => /^LAKE COUNTY BCC GENERAL FUND$/i.test(row[0]));
  if (!year || !county) throw Error('Missing Lake assessment year or county tax row');

  function amount(value) {
    const cleaned = value?.replace(/[$,]/g, '');
    if (!/^\d+(?:\.\d+)?$/.test(cleaned)) throw Error('Invalid appraiser value');
    return Number(cleaned);
  }
  // The appraiser reports working assessments and estimated taxes, not a final bill.
  const tax = {
    tax_year: Number(year),
    property_market_value_amount: amount(county[1]),
    property_assessed_value_amount: amount(county[2]),
    county_taxable_value_amount: amount(county[3]),
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  const school = rows.find((row) => /^SCHOOL BOARD STATE$/i.test(row[0]));
  const municipality = rows.find((row) => /^CITY OF /i.test(row[0]));
  if (school) tax.school_taxable_value_amount = amount(school[3]);
  if (municipality) tax.city_taxable_value_amount = amount(municipality[3]);
  const total = rows.find((row) => /^Total:/i.test(row[4]));
  if (total) tax.millage_rate = amount(total[4].replace(/^Total:\s*/i, ''));
  await writeJson('tax', tax);
  await link('tax_has_file', 'tax', 'file');
  await link('property_has_tax', 'property', 'tax');
  await link('tax_has_source_http_request', 'tax', appraiser);
}
