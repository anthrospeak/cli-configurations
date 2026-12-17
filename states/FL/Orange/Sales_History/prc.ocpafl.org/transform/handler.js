import { load } from 'cheerio';
// The OCPA card lists the section first. The GIS key starts with range.
function cardId($) {
  const parts = $('h1')
    .first()
    .text()
    .match(
      /Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i,
    );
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
  const suffix =
    parts.length > 1 && suffixes.find((s) => s.toUpperCase() === parts[parts.length - 1]);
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
  const capture = input.captures.captures.find((c) => /^property-card-sale-\d+$/.test(c.name));
  if (!capture) throw Error('Missing selected sale capture');
  const i = Number(capture.name.split('-').pop());
  const document = input.capture_documents?.[capture.name];
  const source = capture.request;
  if (!document || !source) throw Error('Use --embed-captures with an original prepare response');
  await writeJson('source_http_request', source);
  await writeRelationship({
    type: 'source_http_request_has_source_document',
    name: 'source_http_request_has_source_document',
    from: 'source_http_request',
    to: document,
  });
  const $ = load(await readCapture(capture.name));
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

  if (/\bhotel\b/i.test(use)) property.property_usage_type = 'Hotel';
  if (/\bgolf course\b/i.test(use)) property.property_usage_type = 'GolfCourse';
  const plat = legal?.match(/^(.+?)\s+\d+\/\d+\s+(?:LOT|PARCEL)\s+[A-Z0-9-]+$/i);
  if (plat) property.subdivision = plat[1];
  const years = $('td.HeaderColumn')
    .filter((_, el) => $(el).text().trim() === 'Actual Year Built')
    .toArray()
    .map((el) => $(el).next().text().trim());
  if (years.length && years.every((y) => y === years[0] && /^[1-2]\d{3}$/.test(y)))
    property.property_structure_built_year = Number(years[0]);
  if (years.some((y) => /^[1-2]\d{3}$/.test(y))) property.build_status = 'Improved';
  // Only count units on the matching rental/hotel row. Other rows can be tower sites or land areas.
  if (/multi.fam|\bhotel\b/i.test(use)) {
    const unitRows = $('#LandGrid tr.DataRow, #LandGrid tr.alt')
      .toArray()
      .map((row) => $(row).find('td'))
      .filter((c) => c.eq(0).text().trim() === use);
    const units =
      unitRows.length === 1 &&
      unitRows[0]
        .eq(2)
        .text()
        .trim()
        .match(/^([\d,]+) Units$/i);
    if (units && Number(units[1].replace(/,/g, '')) > 0) {
      property.number_of_units = Number(units[1].replace(/,/g, ''));
      if (/multi.fam/i.test(use) && property.number_of_units > 10)
        property.structure_form = 'MultiFamilyMoreThan10';
    }
  }
  const link = (type, from, to, index = '') =>
    writeRelationship({ type, name: type + index, from, to });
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
  // Only the subject parcel's sales, excluding comparable sales.
  const rows = $('#SalesGrid tr.DataRow, #SalesGrid tr.alt');
  if (i >= rows.length) throw Error('No OCPA sales history for this parcel');

  // The selected transfer owns the two singleton relationships, even when it is not the latest.
  const order = [
    i,
    ...rows
      .toArray()
      .map((_, index) => index)
      .filter((index) => index !== i),
  ];

  const seen = new Set();
  for (const index of order) {
    const cells = rows.eq(index).find('td');
    const date = cells
      .eq(0)
      .text()
      .trim()
      .match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!date) {
      if (index === i) throw Error('Unsupported OCPA sale date');
      continue;
    }
    const transfer = [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-');
    const amount = money(cells.eq(1).text());
    const instrument = cells.eq(2).text().trim();
    const reference = cells.eq(3).text().trim();
    const kind = cells
      .eq(4)
      .text()
      .trim()
      .replace(/\s*-\s*Multiple Parcels$/i, '');
    const key = JSON.stringify([transfer, amount, instrument, reference, kind]);
    if (seen.has(key)) continue;
    seen.add(key);
    const sale = { ownership_transfer_date: transfer };
    if (amount != null) sale.purchase_price_amount = amount;
    const name = 'sales_history_' + index;
    await writeJson(name, sale);
    await link('sales_history_has_source_http_request', name, 'source_http_request', '_' + index);

    if (index === i) {
      await link('property_has_sales_history', 'property', name, '_' + index);
      await link('sales_history_has_file', name, 'file');
    }
  }
}
