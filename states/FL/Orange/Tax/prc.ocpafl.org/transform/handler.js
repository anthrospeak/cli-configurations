import { load } from 'cheerio';
// The OCPA card lists the section first. The GIS key starts with range.
function cardId($) {
  const parts = $('h1')
    .first()
    .text()
    .match(/Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i);
  if (!parts) throw Error('Missing OCPA property record heading');
  return parts[3] + parts[2] + parts[1] + parts.slice(4).join('');
}
function address(line, city, zip = null, plus = null) {
  const parts = line.trim().toUpperCase().split(/\s+/);
  const num = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null;
  const unit = parts.findIndex((s) => /^(?:#|APT$|UNIT$|STE$)/.test(s));
  const unitId =
    unit < 0
      ? null
      : parts
          .splice(unit)
          .join(' ')
          .replace(/^(?:#|UNIT|APT|STE)\s*/, '') || null;
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffixes =
    'Blvd Pike Ldg Cv Hwy Ave Row Cir Trl Way Aly Pkwy Dr Pt Lndg Rd Ter Bnd Plz St Ln Trce Gln Pl Path Run Xing Pass Mnr Sq Ct Loop Walk Grv'.split(
      ' ',
    );
  const suffix = parts.length > 1 && suffixes.find((s) => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  if (!parts.length || !city) throw Error('Incomplete situs address');
  return {
    street_number: num,
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unitId,
    route_number: null,
    city_name: city.toUpperCase(),
    state_code: 'FL',
    country_code: 'US',
    county_name: 'Orange',
    postal_code: zip,
    plus_four_postal_code: plus,
  };
}
function money(text) {
  const value = text.trim().replace(/[$,]/g, '');
  return /^\d+(\.\d+)?$/.test(value) ? Number(value) : null;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const document = input.capture_documents?.['property-card'];
  const source = input.captures.captures.find((c) => c.name === 'property-card')?.request;
  if (!document || !source) throw Error('Use --embed-captures with an original prepare response');
  await writeJson('source_http_request', source);
  await writeRelationship({
    type: 'source_http_request_has_source_document',
    name: 'source_http_request_has_source_document',
    from: 'source_http_request',
    to: document,
  });
  const $ = load(await readCapture('property-card'));
  const id = cardId($);
  const url = 'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + id;
  if (source.url !== url || (input.parcel && input.parcel.parcel_identifier !== id))
    throw Error('Property card does not match the request');

  const physical = $('fieldset').filter(
    (_, el) => $(el).find('legend').text().trim() === 'Physical Address',
  );
  const lines = (physical.html() || '')
    .split(/<br\s*\/?>/i)
    .map((s) =>
      s
        .replace(/<legend>.*?<\/legend>/i, '')
        .replace(/<[^>]+>/g, '')
        .trim(),
    )
    .filter(Boolean);
  const city = lines[1]?.match(/^(.+?),\s*FL\s+(\d{5})(?:-(\d{4}))?$/i);
  if (!city) throw Error('OCPA does not provide a complete physical address');
  const situs = address(lines[0], city[1], city[2], city[3]);
  const use = $('#PropertyUse').text().trim();
  if (!use) throw Error('Missing OCPA property use');
  const legal = $('#PropertyDescription').text().trim().replace(/\s+/g, ' ') || null;
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: /vacant|agricultural land|^00\d\d/i.test(use)
      ? 'LandParcel'
      : /\bcondo/i.test(use)
        ? 'Unit'
        : /mobile home|manufactured home/i.test(use)
          ? 'ManufacturedHome'
          : $('td.HeaderColumn').length
            ? 'Building'
            : 'LandParcel',
    zoning: $('#LandGrid tr.DataRow td').eq(1).text().trim() || null,
  };
  if (/residential|single fam|multi.fam|townhouse|duplex|apartment/i.test(use))
    property.property_usage_type = 'Residential';
  if (/commercial/i.test(use)) property.property_usage_type = 'Commercial';
  if (/industrial/i.test(use)) property.property_usage_type = 'Industrial';
  const years = $('td.HeaderColumn').filter((_, el) => $(el).text().trim() === 'Actual Year Built');
  const year = years.first().next().text().trim();
  if (years.length === 1 && /^\d{4}$/.test(year) && +year)
    property.property_structure_built_year = +year;

  const link = (type, from, to, index = '') => writeRelationship({ type, name: type + index, from, to });
  await writeJson('property', property);
  await writeJson('normalized_address', situs);
  await writeJson('location', {
    range: id.slice(0, 2),
    township: id.slice(2, 4),
    section: id.slice(4, 6),
    block: legal?.match(/\b(?:BLK|BLOCK)\s+([A-Z0-9]+)\b/i)?.[1] || null,
    lot: legal?.match(/\bLOT\s+([A-Z0-9]+)\b/i)?.[1] || null,
  });
  await link('property_has_source_http_request', 'property', 'source_http_request');
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');
  await writeJson('file', {
    name: 'Orange County Property Appraiser property record',
    original_url: url,
  });
  await link('property_has_file', 'property', 'file');
  // The historical table stores a nested vertical table for each value column.
  const grid = $('table.BenefitsGrid')
    .filter((_, el) => $(el).find('th').first().text().trim() === 'Tax Year Values')
    .first();
  const values = {};
  grid.find('th.ValueColumnHeader').each((i, th) => {
    const column = grid.find('td.DataCell').eq(i);
    values[$(th).text().trim()] = column
      .find('td.ValueCell')
      .toArray()
      .map((td) => money($(td).text()));
  });
  const taxYears = grid.find('tr.MetaRow');
  const certified = $('#TaxableValueLabel')
    .text()
    .match(/(\d{4}) Taxable Value and Certified Taxes/);
  // Current certified taxes may include separate non-ad valorem assessments.
  const taxes = $('#AdTaxGrid tr');
  const county = taxes
    .filter((_, row) => /^Orange County \(General\)/i.test($(row).find('td').first().text().trim()))
    .first()
    .find('td');
  const total = taxes.last().find('td');
  const ad = money(total.eq(5).text());
  const other = /no Non-Ad Valorem Assessments/i.test($('#NonAdGrid').text())
    ? 0
    : money($('#NonAdGrid tr').last().find('td').eq(4).text());
  let count = 0;
  for (let i = 0; i < taxYears.length; i++) {
    const row = taxYears.eq(i);
    if (!row.find('img[title="Certified Tax Roll"]').length) continue;
    const year = row.find('td.MetaDescription').text().trim();
    const market = values['Market Value']?.[i],
      assessed = values['Assessed Value']?.[i];
    if (!/^\d{4}$/.test(year) || market == null || assessed == null)
      throw Error('Incomplete certified tax row');
    const tax = {
      tax_year: +year,
      property_market_value_amount: market,
      property_assessed_value_amount: assessed,
      property_land_amount: values.Land?.[i],
      property_building_amount: values['Building(s)']?.[i] ?? null,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    };
    if (tax.property_land_amount == null) delete tax.property_land_amount;
    if (year === certified?.[1]) {
      const countyTaxable = money(county.eq(3).text());
      if (countyTaxable != null) tax.county_taxable_value_amount = countyTaxable;
      tax.property_exemption_amount = money(county.eq(2).text());
      tax.millage_rate = money(total.eq(4).find('span').first().text());
      if (ad != null && other != null && $('#NonAdValoremLabel').text().includes(year))
        tax.yearly_tax_amount = Math.round((ad + other) * 100) / 100;
    }
    const name = 'tax_' + year;
    await writeJson(name, tax);
    await link('tax_has_source_http_request', name, 'source_http_request', '_' + year);
    await link('property_has_tax', 'property', name, '_' + year);
    await link('tax_has_file', name, 'file', '_' + year);
    count++;
  }
  if (!count) throw Error('No certified tax values for this parcel');
}
