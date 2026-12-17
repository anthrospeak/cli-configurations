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

// Extra features are a physical inventory, not permits. January 1 is a nominal date.
function features($) {
  const found = [];
  for (const row of $('#XFobGrid tr.DataRow, #XFobGrid tr.alt').toArray()) {
    const cells = $(row).find('td');
    const label = cells.eq(0).text().trim();
    const date = cells
      .eq(1)
      .text()
      .trim()
      .match(/^\d{2}\/\d{2}\/((?:18|19|20)\d{2})$/);
    if (!date) continue;
    let type;
    if (/^\d+ - Pool (?:Commercial|Residential)\b/i.test(label)) type = 'PoolSpaInstallation';
    if (/^\d+ - Boat Dock\b/i.test(label)) type = 'DockAndShore';
    if (/^\d+ - Paved Concrete\b/i.test(label)) type = 'SiteDevelopment';
    if (type) found.push({ type, year: Number(date[1]) });
  }
  return found;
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

  const items = features($);
  // Keep the first dated pool/dock as the primary improvement selected during prepare.
  const primary = items.findIndex((item) => item.type !== 'SiteDevelopment');
  if (primary < 0) throw Error('No supported dated pool or dock improvement on the OCPA card');
  const link = (type, from, to, suffix = '') =>
    writeRelationship({ type, name: type + suffix, from, to });
  await writeJson('parcel', { parcel_identifier: id });
  await writeJson('property', property);
  await link('property_has_source_http_request', 'property', 'source_http_request');
  await writeJson('normalized_address', situs);
  let pools = 0;
  for (const [index, item] of items.entries()) {
    const suffix = index === primary ? '' : '_' + (index + 1);
    const name = 'property_improvement' + suffix;
    await writeJson(name, {
      improvement_type: item.type,
      improvement_status: 'Completed',
      completion_date: null,
      contractor_type: null,
    });
    await link('property_has_property_improvement', 'property', name, suffix);
    await link('property_improvement_has_source_http_request', name, 'source_http_request', suffix);
    if (index === primary) {
      await link('parcel_has_property_improvement', 'parcel', name);
      await link('property_improvement_has_address', name, 'normalized_address');
    }
    if (item.type === 'PoolSpaInstallation') {
      pools++;
      const room = 'layout_' + pools;
      await writeJson(room, layout('Pool Area', pools, true, true, { built_year: item.year }));
      await link('layout_has_source_http_request', room, 'source_http_request', '_' + pools);
      if (pools === 1) await link('property_improvement_has_layout', name, room);
    }
  }
}
