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
  await writeJson('parcel', { parcel_identifier: id });
  await link('property_has_parcel', 'property', 'parcel');

  // The owner and mailing address are separate from the situs and from historical parties.
  const field = (label) =>
    $('fieldset')
      .filter((_, el) => $(el).find('legend').text().trim() === label)
      .first()
      .clone();
  const names = field('Names');
  names.find('legend').remove();
  const owner = names.text().trim().replace(/\s+/g, ' ');
  if (/\b(?:L\.?L\.?C|Inc|Corp|Ltd|LP)\.?$/i.test(owner) && !names.find('br').length) {
    await writeJson('company', { name: owner, sunbiz_document_number: null });
    await link('company_has_property', 'company', 'property');
    await link('company_has_source_http_request', 'company', 'source_http_request');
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
      const mail = address(parts[0], place[1], place[3], place[4]);
      mail.state_code = place[2].toUpperCase();
      delete mail.county_name;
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
  if (buildings.length) {
    await writeJson('structure', { ...blankStructure(), number_of_buildings: buildings.length });
    await link('property_has_structure', 'property', 'structure');
    await link('structure_has_source_http_request', 'structure', 'source_http_request');
  }
  // Only the building sketch reference carries the actual building number.
  // The sequence of tables does not necessarily start at building 1.
  for (const [offset, table] of buildings.entries()) {
    const index = offset + 1;
    const info = {};
    $(table)
      .find('td.HeaderColumn')
      .each((_, cell) => {
        info[$(cell).text().trim()] = $(cell).next().text().trim();
      });
    const block = $(table).closest('tr');
    const token = block.next('tr').find('img[src*="/q/"]').first().attr('src')?.split('/q/')[1];
    // The ASP.NET URL token ends in its padding count. Only decode complete base64 blocks.
    const encoded = token
      ?.match(/^([A-Za-z0-9_-]+)[012]$/)?.[1]
      .replace(/-/g, '+')
      .replace(/_/g, '/');
    const sketch =
      encoded &&
      Buffer.from(encoded.slice(0, encoded.length - (encoded.length % 4)), 'base64')
        .toString('utf8')
        .match(/\/BuildingSketches\/\d+\/\d+_(\d+)\.jpg/i);
    const building = sketch ? Number(sketch[1]) : null;
    const number = (value) =>
      /^\d[\d,]*(?: sqft)?$/i.test(value) ? Number(value.replace(/,| sqft/gi, '')) : null;
    const year = info['Actual Year Built'];
    const living = number(info['Living Area']);
    const gross = number(info['Gross Area']);
    const parent = 'layout_building_' + index;
    const shell = 'structure_' + index;
    const details = { building_number: building };
    if (/^[1-2]\d{3}$/.test(year)) details.built_year = Number(year);
    if (gross != null) details.total_area_sq_ft = gross;
    if (living != null) details.livable_area_sq_ft = living;
    await writeJson(parent, layout('Building', index, false, living > 0, details));
    await link('property_has_layout', 'property', parent, '_' + index);
    await link('layout_has_source_http_request', parent, 'source_http_request', '_' + index);
    const structure = blankStructure();
    if (number(info.Floors) > 0) structure.number_of_stories = number(info.Floors);
    if (info['Interior Wall'] === 'Drywall')
      structure.interior_wall_surface_material_primary = 'Drywall';
    if (info['Exterior Wall'] === 'Cb.Stucco') {
      structure.primary_framing_material = 'Concrete Block';
      structure.exterior_wall_material_primary = 'Stucco';
    }
    if (info['Exterior Wall'] === 'Wood.Fr.St') structure.primary_framing_material = 'Wood Frame';
    const areas = {};
    const spaces = [];
    // The subarea table is beside this building's facts, never a parcel-wide breakdown.
    block
      .find('table.PrintableGrid')
      .filter(
        (_, t) => $(t).find('tr.HeaderRow td').first().text().trim() === 'Subarea Description',
      )
      .find('tr:not(.HeaderRow)')
      .each((_, row) => {
        const cells = $(row).find('td');
        const code = cells
          .eq(0)
          .text()
          .trim()
          .match(/^([A-Z]{3}) - /)?.[1];
        const area = number(cells.eq(1).text().trim());
        if (!code || !(area > 0)) return;
        areas[code] = (areas[code] || 0) + area;
        const type = {
          FOP: 'Open Porch',
          FGR: 'Attached Garage',
          FST: 'Storage Room',
          UST: 'Storage Room',
          STP: 'Stoop',
          PTO: 'Patio',
          KTA: 'Kitchen',
          AOF: 'Office Room',
          GOF: 'Office Room',
          BRA: 'Bar Area',
          BRG: 'Bar Area',
          LBE: 'Lobby / Entry Hall',
          LBA: 'Lobby / Entry Hall',
          LBG: 'Lobby / Entry Hall',
        }[code];
        if (type)
          spaces.push({
            type,
            area,
            exterior: ['FOP', 'STP', 'PTO'].includes(code),
            finished: code !== 'UST',
          });
      });
    if (areas.FUS) structure.finished_upper_story_area = areas.FUS;
    if (areas.BAS && areas.BAS + (areas.FUS || 0) === living)
      structure.finished_base_area = areas.BAS;
    await writeJson(shell, structure);
    await link('layout_has_structure', parent, shell, '_' + index);
    await link('structure_has_source_http_request', shell, 'source_http_request', '_' + index);
    // Reported counts belong to the building table. Never multiply them by land units.
    const beds = number(info.Beds);
    for (let k = 0; k < beds; k++)
      spaces.push({ type: 'Bedroom', finished: true, exterior: false });
    if (/^\d+(?:\.0|\.5)?$/.test(info.Baths)) {
      for (let k = 0; k < Math.floor(+info.Baths); k++)
        spaces.push({ type: 'Full Bathroom', finished: true, exterior: false });
      if (+info.Baths % 1 === 0.5)
        spaces.push({ type: 'Half Bathroom / Powder Room', finished: true, exterior: false });
    }
    for (const [position, room] of spaces.entries()) {
      const suffix = '_' + index + '_' + (position + 1);
      const name = 'layout_space' + suffix;
      await writeJson(
        name,
        layout(room.type, index + '.' + (position + 1), room.exterior, room.finished, {
          building_number: building,
          size_square_feet: room.area ?? null,
        }),
      );
      await link('layout_has_layout', parent, name, suffix);
      await link('layout_has_source_http_request', name, 'source_http_request', suffix);
    }
  }
  // County supports a deed for every transfer, unlike the singleton Sales History group.
  const rows = $('#SalesGrid tr.DataRow, #SalesGrid tr.alt');

  const seen = new Set();
  for (let index = 0; index < rows.length; index++) {
    const cells = rows.eq(index).find('td');
    const date = cells
      .eq(0)
      .text()
      .trim()
      .match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!date) continue;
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
    else if (/Fire/i.test(name)) category = 'Fire District';
    else if (/Library/i.test(name)) category = 'Library District';
    else if (/Water|Wmd/i.test(name)) category = 'Water District';
    else if (/Taxing District/i.test(name)) category = 'Special District';
    if (cells.length === 5) {
      if ($('#NonAdValoremLabel').text().includes(certified?.[1]))
        authorities.push({ name, category });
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
  const sumAmounts = (cells, expected) => {
    const amounts = cells.toArray().map((el) => money($(el).text()));
    return amounts.length && amounts.length === expected && amounts.every((v) => v != null)
      ? amounts.reduce((a, b) => a + b, 0)
      : null;
  };
  const buildingValues = (label) =>
    sumAmounts(
      $('td.HeaderColumn')
        .filter((_, el) => $(el).text().trim() === label)
        .next(),
      years.length,
    );

  for (let i = 0; i < taxYears.length; i++) {
    const row = taxYears.eq(i);
    if (!row.find('img[title="Certified Tax Roll"]').length) continue;
    const year = row.find('td.MetaDescription').text().trim();
    const market = values['Market Value']?.[i],
      assessed = values['Assessed Value']?.[i];
    if (!/^\d{4}$/.test(year) || market == null || assessed == null) continue;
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

      if (countyTaxable != null && assessed === money(county.eq(1).text()))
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
      // The separate appraisal inventory reports current values only. Never backfill earlier rolls.
      const buildings = buildingValues('Building Value');
      const cost = buildingValues('Estimated New Cost');
      const landRows = $('#LandGrid tr.DataRow, #LandGrid tr.alt');
      const land = sumAmounts(
        landRows.map((_, row) => $(row).find('td').get(4)),
        landRows.length,
      );
      if (land != null && tax.property_land_amount == null) tax.property_land_amount = land;
      if (buildings != null && tax.property_building_amount == null)
        tax.property_building_amount = buildings;
      if (cost != null) tax.building_replacement_cost_amount = cost;
      tax.property_exemption_amount = money(county.eq(2).text());
      tax.millage_rate = money(total.eq(4).find('span').first().text());
      if (ad != null && other != null && $('#NonAdValoremLabel').text().includes(year))
        tax.yearly_tax_amount = Math.round((ad + other) * 100) / 100;
    }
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
