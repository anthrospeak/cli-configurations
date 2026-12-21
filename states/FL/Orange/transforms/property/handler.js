import { load } from 'cheerio';
function propertyCard($) {
  const heading = $('h1');
  const parts = heading
    .text()
    .trim()
    .match(
      /^Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i,
    );
  if (heading.length !== 1 || !parts) return { reason: 'INVALID_PROPERTY_HEADING' };
  const id = parts[3] + parts[2] + parts[1] + parts.slice(4).join('');
  const physical = $('fieldset')
    .filter((_, el) => $(el).children('legend').text().trim() === 'Physical Address')
    .clone();
  if (physical.length !== 1) return { reason: 'NO_UNIQUE_PHYSICAL_ADDRESS' };
  physical.find('legend').remove();
  physical.find('br').replaceWith('\n');
  const lines = physical
    .text()
    .split(/\n/)
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  const city = lines[1]?.match(/^([A-Z][A-Z .'-]*),\s*FL\s+(\d{5})(?:-(\d{4}))?$/i);
  if (lines.length !== 2 || !city || city[2] === '00000')
    return { reason: 'INCOMPLETE_PHYSICAL_ADDRESS' };
  const situs = address(lines[0], city[1], city[2], city[3]);
  if (situs.reason) return situs;
  if (
    /\b(?:condo|condominium)\b/i.test($('#PropertyUse').text()) &&
    !situs.unit_identifier &&
    /\bUNIT\s+[A-Z0-9]/i.test($('#PropertyDescription').text())
  )
    return { reason: 'MISSING_CONDOMINIUM_UNIT' };
  return { id, situs, street: lines[0].toUpperCase() };
}
function address(line, city, zip = null, plus = null) {
  const parts = line.trim().toUpperCase().split(/\s+/);
  const num = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null;
  const unit = parts.findIndex((s) => /^(?:#|APT$|UNIT$|STE$|SUITE$)/.test(s));
  const unitId =
    unit < 0
      ? null
      : parts
          .splice(unit)
          .join(' ')
          .replace(/^(?:#|UNIT|APT|STE|SUITE)\s*/, '') || null;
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
  if (
    !num ||
    !/^[1-9]/.test(num) ||
    !parts.length ||
    !city ||
    !/[A-Z]/.test(parts.join(' ')) ||
    /^(?:UNKNOWN|UNASSIGNED|TBD|NONE|N\/A|NO ADDRESS)$/.test(parts.join(' ')) ||
    (unit >= 0 && !/^[A-Z0-9][A-Z0-9.-]*$/.test(unitId || ''))
  )
    return { reason: 'INVALID_STREET_OR_UNIT' };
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

function calendar(value) {
  const parts = value.match(/^(\d{1,2})\/(\d{1,2})\/((?:18|19|20)\d\d)$/);
  if (!parts) return null;
  const iso = [parts[3], parts[1].padStart(2, '0'), parts[2].padStart(2, '0')].join('-');
  if (!Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString().slice(0, 10) !== iso)
    return null;
  return iso;
}
function layout(type, index, exterior, finished, details) {
  return {
    flooring_material_type: null,
    size_square_feet: null,
    has_windows: null,
    window_design_type: null,
    window_material_type: null,
    window_treatment_type: null,
    furnished: null,
    paint_condition: null,
    flooring_wear: null,
    clutter_level: null,
    visible_damage: null,
    countertop_material: null,
    cabinet_style: null,
    fixture_finish_quality: null,
    design_style: null,
    natural_light_quality: null,
    decor_elements: null,
    pool_type: null,
    pool_equipment: null,
    spa_type: null,
    safety_features: null,
    view_type: null,
    lighting_features: null,
    condition_issues: null,
    pool_condition: null,
    pool_surface_type: null,
    pool_water_quality: null,
    space_type: type,
    space_type_index: String(index),
    is_exterior: exterior,
    is_finished: finished,
    ...details,
  };
}
function money(text) {
  const raw = text.trim();
  return /^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)
    ? Number(raw.replace(/[$,]/g, ''))
    : null;
}
function sales($) {
  const grid = $('table#SalesGrid');
  if (!grid.length) return [];
  const headers = grid
    .find('tr.HeaderRow th')
    .toArray()
    .map((el) => $(el).text().trim())
    .slice(0, 5);
  if (
    grid.length !== 1 ||
    headers.join('|') !== 'Sale Date|Sale Amount|Instrument #|Book/Page|Deed Code'
  )
    return { reason: 'INVALID_SALES_TABLE' };
  const seen = new Set();
  const records = [];
  let empty = false;
  for (const row of grid.find('tr.DataRow,tr.alt').toArray()) {
    const cells = $(row).children('td');
    if (cells.length === 1 && /^no (?:sales|records)\b/i.test(cells.text().trim())) {
      empty = true;
      continue;
    }
    if (cells.length < 5) return { reason: 'INCOMPLETE_SALE' };
    const transfer = calendar(cells.eq(0).text().trim());
    if (!transfer) return { reason: 'INVALID_SALE_DATE' };
    const raw = cells.eq(1).text().trim();
    const amount = money(raw);
    if (raw && amount === null) return { reason: 'INVALID_SALE_AMOUNT' };
    const instrument = cells.eq(2).text().trim();
    const reference = cells.eq(3).text().trim();
    if (
      (instrument && !/^\d{11}$/.test(instrument)) ||
      (reference && !/^(?:\d+\s*\/\s*\d+|\/)$/.test(reference))
    )
      return { reason: 'INVALID_SALE_REFERENCE' };
    const kind = cells
      .eq(4)
      .text()
      .trim()
      .replace(/\s*-\s*Multiple Parcels$/i, '');
    const key = JSON.stringify([transfer, amount, instrument, reference, kind]);
    if (seen.has(key)) continue;
    seen.add(key);
    records.push({ transfer, amount, instrument, reference, kind });
  }
  if (empty && records.length) return { reason: 'CONFLICTING_SALES' };
  if (!empty && !records.length) return { reason: 'UNRECOGNIZED_SALE_ROWS' };
  return records.sort((a, b) => (a.transfer === b.transfer ? 0 : a.transfer > b.transfer ? -1 : 1));
}
function taxRoll($) {
  // The historical table stores a nested vertical table for each value column.
  const grid = $('table.BenefitsGrid').filter(
    (_, el) => $(el).find('th').first().text().trim() === 'Tax Year Values',
  );
  if (
    grid.length > 1 ||
    grid.find('th.ValueColumnHeader').length !== grid.find('td.DataCell').length
  )
    return { reason: 'AMBIGUOUS_TAX_TABLE' };
  const values = Object.create(null);
  for (const [i, th] of grid.find('th.ValueColumnHeader').toArray().entries()) {
    const column = grid.find('td.DataCell').eq(i);
    if (
      $(th).text().trim() in values ||
      column.find('td.ValueCell').length !== grid.find('tr.MetaRow').length
    )
      return { reason: 'MISALIGNED_TAX_VALUES' };
    values[$(th).text().trim()] = column
      .find('td.ValueCell')
      .toArray()
      .map((td) => money($(td).text()));
  }
  const taxYears = grid.find('tr.MetaRow');
  const certified = $('#TaxableValueLabel')
    .text()
    .trim()
    .match(/^(\d{4}) Taxable Value and Certified Taxes$/);
  const nonAdYear = $('#NonAdValoremLabel')
    .text()
    .trim()
    .match(/^(\d{4}) Non-Ad Valorem Assessments$/)?.[1];
  // Current certified taxes may include separate non-ad valorem assessments.
  const taxes = $('#AdTaxGrid tr');
  const county = taxes
    .filter((_, row) => /^Orange County \(General\)/i.test($(row).find('td').first().text().trim()))
    .first()
    .find('td');
  const total = taxes
    .last()
    .filter((_, row) => !$(row).children('td').first().text().trim() && $(row).find('b').length > 0)
    .children('td');
  const ad = money(total.eq(5).text());
  const other = /no Non-Ad Valorem Assessments/i.test($('#NonAdGrid').text())
    ? 0
    : money($('#NonAdGrid tr').last().children('td').eq(4).find('b').text());

  const authorities = [];
  for (const row of $(
    '#AdTaxGrid tr.DataRow, #AdTaxGrid tr.alt, #NonAdGrid tr.DataRow, #NonAdGrid tr.alt',
  ).toArray()) {
    const cells = $(row).find('td');
    const name = cells.eq(0).text().trim().replace(/\s+/g, ' ');
    if (cells.length < 5 || !name) continue;
    let category = null;
    if (/^Orange County \(General\)/i.test(name)) category = 'County';
    else if (/^Public Schools/i.test(name)) category = 'School District';
    else if (/\bFire District\b/i.test(name)) category = 'Fire District';
    else if (/\bLibrary District\b/i.test(name)) category = 'Library District';
    else if (/\bWmd\b/i.test(name)) category = 'Water District';
    else if (/Taxing District/i.test(name)) category = 'Special District';
    if (cells.length === 5) {
      if (nonAdYear && nonAdYear === certified?.[1]) authorities.push({ name, category });
    } else {
      authorities.push({
        name,
        category,
        taxable: money(cells.eq(3).text()),
        exemption: money(cells.eq(2).text()),
        mills: money(cells.eq(4).find('span').first().text()),
      });
    }
  }
  // A district-wide figure is safe only when the levy rows agree.
  function taxableFor(categories) {
    const amounts = authorities
      .filter((a) => categories.includes(a.category) && 'taxable' in a)
      .map((a) => a.taxable);
    return amounts.length && amounts.every((v) => v === amounts[0]) ? amounts[0] : null;
  }
  const rows = [];
  const seenYears = new Set();
  for (let i = 0; i < taxYears.length; i++) {
    const row = taxYears.eq(i);
    if (!row.find('img[title="Certified Tax Roll"]').length) continue;
    const year = row.find('td.MetaDescription').text().trim();
    if (seenYears.has(year)) return { reason: 'DUPLICATE_TAX_YEAR' };
    seenYears.add(year);
    const market = values['Market Value']?.[i],
      assessed = values['Assessed Value']?.[i];
    if (!/^(?:18|19|20)\d{2}$/.test(year) || market == null || assessed == null) continue;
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

      if (
        countyTaxable != null &&
        authorities.filter((a) => 'taxable' in a).every((a) => a.taxable === countyTaxable)
      )
        tax.property_taxable_value_amount = countyTaxable;
      const school = taxableFor(['School District']);
      const special = taxableFor([
        'Fire District',
        'Special District',
        'Water District',
        'Library District',
      ]);
      if (school != null) tax.school_taxable_value_amount = school;
      if (special != null) tax.special_district_taxable_value_amount = special;
      // Undated inventory values cannot be assigned to a certified roll.
      const exemption = money(county.eq(2).text());
      const levyRows = $('#AdTaxGrid tr.DataRow, #AdTaxGrid tr.alt').toArray();
      if (
        exemption != null &&
        levyRows.length &&
        levyRows.every((r) => money($(r).children('td').eq(2).text()) === exemption)
      )
        tax.property_exemption_amount = exemption;
      tax.millage_rate = money(total.eq(4).find('span').first().text());
      if (ad != null && other != null && nonAdYear === year)
        tax.yearly_tax_amount = Math.round((ad + other) * 100) / 100;
    }
    rows.push(tax);
  }
  return { rows, authorities, certified };
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const [capture] = input.captures.captures;
  const document = input.capture_documents?.['property-card'];
  const source = capture?.request;
  if (
    input.captures.captures.length !== 1 ||
    capture?.name !== 'property-card' ||
    source?.method !== 'GET'
  )
    return reject('INVALID_PROPERTY_CAPTURE');
  if (!document) throw Error('Need one embedded OCPA response');
  const $ = load(await readCapture('property-card'));
  const { id, situs, reason } = propertyCard($);
  if (reason) return reject(reason);
  const url = 'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + id;
  if (
    source.url !== url ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id)
  )
    return reject('WRONG_PROPERTY_CARD');
  const transfers = sales($);
  if (transfers.reason) return reject(transfers.reason);
  const use = $('#PropertyUse').text().trim();
  if (!use) return reject('MISSING_PROPERTY_USE');
  const legal = $('#PropertyDescription').text().trim().replace(/\s+/g, ' ') || null;
  if (!legal && !$('#LandGrid tr.DataRow').length && !$('td.HeaderColumn').length)
    return reject('NO_LAND_OR_STRUCTURE');
  const roll = taxRoll($);
  if (roll.reason) return reject(roll.reason);
  const { authorities, certified } = roll;
  // The owner and mailing address are separate from the situs and from historical parties.
  let mail;
  const field = (label) =>
    $('fieldset')
      .filter((_, el) => $(el).find('legend').text().trim() === label)
      .first()
      .clone();
  const names = field('Names');
  names.find('legend').remove();
  const owner = names.text().trim().replace(/\s+/g, ' ');
  const company = /\b(?:L\.?L\.?C|Inc|Corp|Ltd|LP)\.?$/i.test(owner) && !names.find('br').length;
  if (company) {
    const mailing = field('Mailing Address');
    mailing.find('legend').remove();
    mailing.find('br').replaceWith('\n');
    const parts = mailing
      .text()
      .split(/\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const place = parts[1]?.match(/^(.+?),\s*([A-Z]{2})\s+(\d{5})(?:-(\d{4}))?$/i);
    if (parts.length === 2 && place && /^\d+\s+/.test(parts[0])) {
      mail = address(parts[0], place[1], place[3], place[4]);
      if (mail.reason) return reject(mail.reason);
      mail.state_code = place[2].toUpperCase();
      delete mail.county_name;
    }
  }
  await writeJson('source_http_request', source);
  await writeRelationship({
    type: 'source_http_request_has_source_document',
    name: 'source_http_request_has_source_document',
    from: 'source_http_request',
    to: document,
  });
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: /vacant|agricultural land|^00\d\d/i.test(use)
      ? 'LandParcel'
      : /\bcondo/i.test(use)
        ? 'Unit'
        : /mobile home|manufactured home/i.test(use)
          ? 'ManufacturedHome'
          : $('td.HeaderColumn')
                .toArray()
                .some((el) => $(el).text().trim() === 'Actual Year Built')
            ? 'Building'
            : 'LandParcel',
    zoning: null,
  };
  const zonings = $('#LandGrid tr.DataRow, #LandGrid tr.alt')
    .toArray()
    .map((row) => $(row).children('td').eq(1).text().trim());
  if (zonings[0] && zonings.every((z) => z === zonings[0])) property.zoning = zonings[0];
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
  await writeJson('parcel', { parcel_identifier: id });
  await link('property_has_parcel', 'property', 'parcel');

  if (company) {
    await writeJson('company', { name: owner, sunbiz_document_number: null });
    await link('company_has_property', 'company', 'property');
    await link('company_has_source_http_request', 'company', 'source_http_request');
    if (mail) {
      await writeJson('normalized_address_mail', mail);
      await link('company_has_mailing_address', 'company', 'normalized_address_mail');
      await link(
        'normalized_address_has_source_http_request',
        'normalized_address_mail',
        'source_http_request',
      );
    }
  }
  const sqft = $('#PropertySizeInSqFt')
    .text()
    .trim()
    .match(/^([\d,]+)\s*sqft\b/i);
  const acres = $('#PropertySizeInAcres')
    .text()
    .trim()
    .match(/^([\d,.]+)\s*acres?\b/i);
  const paved = $('#XFobGrid tr.DataRow, #XFobGrid tr.alt')
    .toArray()
    .some((row) => /^\d+ - Paved Concrete\b/i.test($(row).find('td').first().text().trim()));
  const area = sqft && Number(sqft[1].replace(/,/g, ''));
  const size = acres && Number(acres[1].replace(/,/g, ''));
  if (area > 0 || size > 0 || paved) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    };
    if (area > 0) lot.lot_area_sqft = area;
    if (size > 0) lot.lot_size_acre = size;
    if (paved) lot.paving_type = 'Concrete';
    await writeJson('lot', lot);
    await link('property_has_lot', 'property', 'lot');
    await link('lot_has_source_http_request', 'lot', 'source_http_request');
  }
  const blankStructure = () => ({
    architectural_style_type: null,
    attachment_type: null,
    exterior_wall_material_primary: null,
    exterior_wall_material_secondary: null,
    exterior_wall_condition: null,
    exterior_wall_insulation_type: null,
    flooring_material_primary: null,
    flooring_material_secondary: null,
    subfloor_material: null,
    flooring_condition: null,
    interior_wall_structure_material: null,
    interior_wall_surface_material_primary: null,
    interior_wall_surface_material_secondary: null,
    interior_wall_finish_primary: null,
    interior_wall_finish_secondary: null,
    interior_wall_condition: null,
    roof_covering_material: null,
    roof_underlayment_type: null,
    roof_structure_material: null,
    roof_design_type: null,
    roof_condition: null,
    roof_age_years: null,
    gutters_material: null,
    gutters_condition: null,
    roof_material_type: null,
    foundation_type: null,
    foundation_material: null,
    foundation_waterproofing: null,
    foundation_condition: null,
    ceiling_structure_material: null,
    ceiling_surface_material: null,
    ceiling_insulation_type: null,
    ceiling_height_average: null,
    ceiling_condition: null,
    exterior_door_material: null,
    interior_door_material: null,
    window_frame_material: null,
    window_glazing_type: null,
    window_operation_type: null,
    window_screen_material: null,
    primary_framing_material: null,
    secondary_framing_material: null,
    structural_damage_indicators: null,
  });
  const buildings = $('table.PrintableGrid')
    .filter((_, t) => $(t).find('td.HeaderColumn').length > 0)
    .toArray();
  const structures = [];
  let porchIndex = 0;
  for (const table of buildings) {
    const info = {};
    $(table)
      .find('td.HeaderColumn')
      .each((_, cell) => {
        info[$(cell).text().trim()] = $(cell).next().text().trim();
      });
    if (!info['Type Code'] || !info['Actual Year Built']) continue;
    const structure = blankStructure();
    if (/^[1-9]\d*$/.test(info.Floors)) structure.number_of_stories = Number(info.Floors);
    if (info['Interior Wall'] === 'Drywall')
      structure.interior_wall_surface_material_primary = 'Drywall';
    if (info['Exterior Wall'] === 'Cb.Stucco') structure.exterior_wall_material_primary = 'Stucco';
    const upper = $(table)
      .closest('tr')
      .find('table.PrintableGrid tr')
      .toArray()
      .map((row) => $(row).children('td'))
      .filter((c) => /^FUS - Finished U/i.test(c.eq(0).text().trim()))
      .map((c) => money(c.eq(1).text()));
    if (upper.length && upper.every((x) => x > 0))
      structure.finished_upper_story_area = upper.reduce((a, b) => a + b, 0);
    structures.push(structure);
    // FOP is explicitly a finished open porch. Other subareas and aggregate
    // bedroom/bath counts do not attest both mandatory layout booleans.
    const subareas = $(table)
      .closest('tr')
      .find('table.PrintableGrid')
      .filter(
        (_, grid) =>
          $(grid).find('tr.HeaderRow td').first().text().trim() === 'Subarea Description',
      );
    for (const row of subareas.find('tr:not(.HeaderRow)').toArray()) {
      const cells = $(row).children('td');
      const area = money(cells.eq(1).text());
      if (!/^FOP - Finished O/i.test(cells.eq(0).text().trim()) || !(area > 0)) continue;
      const key = 'layout_porch_' + ++porchIndex;
      await writeJson(
        key,
        layout('Open Porch', porchIndex, true, true, { size_square_feet: area }),
      );
      await link('property_has_layout', 'property', key, '_' + porchIndex);
      await link('layout_has_source_http_request', key, 'source_http_request', '_' + porchIndex);
    }
  }
  if (structures.length) {
    // One property-to-structure relationship. Preserve only facts common to all buildings.
    const summary = { ...blankStructure(), number_of_buildings: structures.length };
    for (const [key, value] of Object.entries(structures[0])) {
      if (
        value != null &&
        structures.every((s) => s[key] === value) &&
        (structures.length === 1 || key !== 'finished_upper_story_area')
      )
        summary[key] = value;
    }
    await writeJson('structure', summary);
    await link('property_has_structure', 'property', 'structure');
    await link('structure_has_source_http_request', 'structure', 'source_http_request');
  }
  // County supports a deed for every transfer, unlike the singleton Sales History group.
  // Sales History has one primary transfer. Prefer the most recent source date.
  for (const [index, { transfer, amount, instrument, reference, kind }] of transfers.entries()) {
    const sale = { ownership_transfer_date: transfer };
    if (amount != null) sale.purchase_price_amount = amount;
    const name = 'sales_history_' + index;
    await writeJson(name, sale);
    await link('sales_history_has_source_http_request', name, 'source_http_request', '_' + index);

    await link('property_has_sales_history', 'property', name, '_' + index);
    const deed = {};
    if (/^\d+$/.test(instrument)) deed.instrument_number = instrument;
    const pair = reference.match(/^(\d+)\s*\/\s*(\d+)$/);
    if (pair) {
      deed.book = pair[1];
      deed.page = pair[2];
    }
    if (['Warranty Deed', 'Special Warranty Deed', 'Quitclaim Deed', 'Tax Deed'].includes(kind))
      deed.deed_type = kind;
    if (Object.keys(deed).length) {
      const doc = 'deed_' + index;
      await writeJson(doc, deed);
      await link('sales_history_has_deed', name, doc, '_' + index);
      await link('deed_has_source_http_request', doc, 'source_http_request', '_' + index);
    }
  }
  for (const tax of roll.rows) {
    const year = String(tax.tax_year);
    const name = 'tax_' + year;
    await writeJson(name, tax);
    await link('tax_has_source_http_request', name, 'source_http_request', '_' + year);
    await link('property_has_tax', 'property', name, '_' + year);

    if (year === certified?.[1]) {
      for (const [index, a] of authorities.entries()) {
        const jurisdiction = 'tax_jurisdiction_' + index;
        await writeJson(jurisdiction, { jurisdiction_name: a.name, jurisdiction_type: a.category });
        await link('tax_has_tax_jurisdiction', name, jurisdiction, '_' + index);
        await link(
          'tax_jurisdiction_has_source_http_request',
          jurisdiction,
          'source_http_request',
          '_' + index,
        );
        if (a.taxable != null && a.exemption != null && a.mills != null) {
          // Preserve the reported zero exemption. A mill is one tenth of one percent.
          const key = 'tax_exemption_' + index;
          await writeJson(key, {
            tax_year: +year,
            exemption_value: a.exemption,
            taxable_value_amount: a.taxable,
            tax_rate: Number((a.mills / 10).toFixed(8)),
          });
          await link('tax_jurisdiction_has_tax_exemption', jurisdiction, key, '_' + index);
          await link(
            'tax_exemption_has_source_http_request',
            key,
            'source_http_request',
            '_' + index,
          );
        }
      }
    }
  }
}
