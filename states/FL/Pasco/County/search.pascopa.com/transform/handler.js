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

  const plat = parsePlat(property.property_legal_description_text);
  if (plat.subdivision) property.subdivision = plat.subdivision;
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
    if (/^00100-Single Family$/i.test(use) && /^0100-Single Family Residential$/i.test($('#lblBuildingUse').text().trim())) {
      property.number_of_units = 1;
    }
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
  await writeJson('location', { section, township: township + 'S', range: range + 'E', block: plat.block ?? null, lot: plat.lot });
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', request);

  await link('parcel_has_source_http_request', 'parcel', request);
  if (legal) await link('property_has_source_http_request', 'property', await source('legal'));

  const features = $('#tblXFLines tbody tr').toArray().map(row => {
    const cells = $(row).children('td');
    return { description: cells.eq(1).text().trim(), year: cells.eq(2).text().trim() };
  });
  const acres = $('#lblAcres').text().trim().replace(/,/g, '');
  const area = /^\d+(?:\.\d+)?$/.test(acres) && Number(acres) > 0 ? Number(acres) : null;
  const driveway = features.some(f => f.description === 'DRVWAY/SIDEWALK CONC');
  const wood = features.some(f => f.description === 'WOODEN FENCE');
  if (area || driveway || wood) {
    await writeJson('lot', {
      lot_size_acre: area, lot_area_sqft: area ? Math.round(area * 43560) || null : null,
      lot_type: null, lot_length_feet: null, lot_width_feet: null, landscaping_features: null,
      view: null, fencing_type: wood ? 'Wood' : null, fence_height: null, fence_length: null,
      driveway_material: driveway ? 'Concrete' : null, driveway_condition: null, lot_condition_issues: null,
    });
    await link('property_has_lot', 'property', 'lot');
    await link('lot_has_source_http_request', 'lot', request);
  }

  async function add(kind, stem, data) {
    await writeJson(stem, data);
    await link('property_has_' + kind, 'property', stem);
    await link(kind + '_has_source_http_request', stem, request);
  }

  // Keep the current, potentially preliminary card separate from the Tax
  // group's certified history. Non-school and school exemptions can differ.
  const year = $('#lbl_tax_year').text().trim();
  function amount(id) {
    const value = $('#' + id).text().trim().replace(/[$,]/g, '');
    if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  }
  if (/^\d{4}$/.test(year) && amount('lblValueJust') !== undefined) {
    const homestead = amount('lblCountyValueHomestead');
    const other = amount('lblCountyOtherExemptions');
    await add('tax', 'tax', {
      tax_year: Number(year), property_market_value_amount: amount('lblValueJust'),
      agricultural_valuation_amount: amount('lblValueAgLand'), property_land_amount: amount('lblValueLand') ?? null,
      property_building_amount: amount('lblValueBuilding') ?? null, property_assessed_value_amount: amount('lblCountyValueAssessed'),
      property_exemption_amount: homestead !== undefined && other !== undefined ? homestead + other : null,
      property_taxable_value_amount: amount('lblValueCountyTaxable'), county_taxable_value_amount: amount('lblValueCountyTaxable'),
      school_taxable_value_amount: amount('lblValueSchoolTaxable'),
      monthly_tax_amount: null, period_start_date: null, period_end_date: null,
    });
    for (const basis of ['County', 'School']) {
      const jurisdiction = 'tax_jurisdiction_' + basis.toLowerCase();
      const taxable = amount('lblValue' + basis + 'Taxable');
      if (taxable === undefined) continue;
      await writeJson(jurisdiction, {
        jurisdiction_name: basis === 'County' ? 'Pasco County' : 'Pasco County School District',
        jurisdiction_type: basis === 'County' ? 'County' : 'School District',
      });
      await link('tax_has_tax_jurisdiction', 'tax', jurisdiction);
      await link('tax_jurisdiction_has_source_http_request', jurisdiction, request);
      for (const kind of ['ValueHomestead', 'OtherExemptions']) {
        const value = amount('lbl' + basis + kind);
        if (!value) continue;
        const exemption = 'tax_exemption_' + basis.toLowerCase() + '_' + kind.toLowerCase();
        await writeJson(exemption, {
          tax_year: Number(year), exemption_type: kind === 'ValueHomestead' ? 'Homestead' : null,
          exemption_value: value, taxable_value_amount: taxable,
        });
        await link('tax_jurisdiction_has_tax_exemption', jurisdiction, exemption);
        await link('tax_exemption_has_source_http_request', exemption, request);
      }
    }
  }

  const counts = new Map();
  let sequence = 0;
  async function space(type, size, exterior, finished, attributes = {}) {
    const index = (counts.get(type) || 0) + 1;
    counts.set(type, index);
    await add('layout', 'layout_' + (++sequence), {
      space_type: type, space_type_index: String(index), size_square_feet: size,
      is_exterior: exterior, is_finished: finished,
      flooring_material_type: null, has_windows: null, window_design_type: null,
      window_material_type: null, window_treatment_type: null, furnished: null,
      paint_condition: null, flooring_wear: null, clutter_level: null,
      visible_damage: null, countertop_material: null, cabinet_style: null,
      fixture_finish_quality: null, design_style: null, natural_light_quality: null,
      decor_elements: null, pool_type: null, pool_equipment: null,
      spa_type: null, safety_features: null, view_type: null,
      lighting_features: null, condition_issues: null, pool_condition: null,
      pool_surface_type: null, pool_water_quality: null,
      ...attributes,
    });
  }

  if (property.property_structure_built_year) {
    const field = key => $('#lblBuilding' + key).text().trim();
    const stories = Number(field('Stories'));
    const structure = emptyStructure();
    if (Number.isFinite(stories) && stories > 0) structure.number_of_stories = stories;
    if (field('ExteriorWall1') === 'Concrete Block Stucco') {
      structure.primary_framing_material = 'Concrete Block';
      structure.exterior_wall_material_primary = 'Stucco';
    }
    if (field('InteriorWall1') === 'Drywall') structure.interior_wall_surface_material_primary = 'Drywall';
    if (field('RoofCover') === 'Asphalt or Composition Shingle') structure.roof_material_type = 'Shingle';
    for (const [i, suffix] of [[1, 'primary'], [2, 'secondary']]) {
      const flooring = field('Flooring' + i);
      if (flooring === 'Ceramic Clay Tile' || flooring === 'Carpet') {
        structure['flooring_material_' + suffix] = flooring === 'Carpet' ? 'Carpet' : 'Ceramic Tile';
      }
    }

    const units = {
      'LIVING AREA': 'Living Area', 'FINISHED GARAGE': 'Attached Garage',
      'FINISHED OPEN PORCH': 'Open Porch', 'FINISHED OPEN ALUM PORCH': 'Open Porch',
      'FINISHED SCREENED PORCH': 'Screened Porch',
    };
    let living = 0;
    let enclosed = 0;
    let complete = true;
    for (const row of $('#tblSubLines tbody tr').toArray()) {
      const cells = $(row).children('td');
      const type = units[cells.eq(1).text().trim()];
      const sqft = Number(cells.eq(2).text().trim().replace(/,/g, ''));
      if (!type || !Number.isInteger(sqft) || sqft <= 0) {
        complete = false;
        continue;
      }
      if (type === 'Living Area') living += sqft;
      if (!type.endsWith('Porch')) enclosed += sqft;
      await space(type, sqft, type.endsWith('Porch'), true, { building_number: 1 });
    }
    if (living) {
      // Use active layout area fields. Screened and open porches are outside the enclosed area.
      await space('Building', complete ? enclosed : null, false, true, {
        building_number: 1, built_year: property.property_structure_built_year,
        livable_area_sq_ft: living, total_area_sq_ft: complete ? enclosed : null,
      });
      if (stories === 1) structure.finished_base_area = living;
    }
    if (Object.values(structure).some(value => value !== null)) await add('structure', 'structure', structure);

    const utility = emptyUtility();
    if (field('AC') === 'Central') utility.cooling_system_type = 'CentralAir';
    if (field('Fuel') === 'Electric') utility.heating_fuel_type = 'Electric';
    if (field('Heat') === 'Forced Air - Ducted') utility.heating_system_type = 'Central';
    if (Object.values(utility).some(value => value !== null)) await add('utility', 'utility', utility);
  }

  for (const { description, year } of features) {
    const attributes = /^[12]\d{3}$/.test(year) ? { built_year: Number(year) } : {};
    // Extra feature units have no area label and the year is not a full installation date.
    if (/^POOL \d+ FOOT DEPTH$/.test(description)) await space('Outdoor Pool', null, true, true, attributes);
    if (description === 'JACUZZI') await space('Jacuzzi', null, true, true, { ...attributes, spa_type: 'Jacuzzi' });
  }

  // The card identifies each deed but dates it only to a month. Keep the
  // document evidence independently of the exact-day Clerk sales history.
  const seen = new Set();
  for (const row of $('#tblSaleLines tbody tr').toArray()) {
    const cells = $(row).children('td');
    const url = cells.first().find('a').attr('href') || '';
    const instrument = /^https:\/\/app\.pascoclerk\.com\/public-pa-results-or-image-view\.asp\?instrument=(\d+)$/i.exec(url)?.[1];
    const parts = cells.first().text().match(/\d+/g);
    if (!instrument || seen.has(instrument) || parts?.length !== 2) continue;
    seen.add(instrument);
    const type = cells.eq(1).text().trim();
    const period = $(row).children('th').text().trim();
    const deed = 'deed_' + seen.size;
    const file = 'file_' + seen.size;
    const deedType = { 'Warranty Deed': 'Warranty Deed', 'Quit Claim Deed': 'Quitclaim Deed',
      'Special Warranty Deed': 'Special Warranty Deed' }[type];
    await writeJson(deed, { book: parts[0], page: parts[1], instrument_number: instrument, deed_type: deedType });
    await link('deed_has_source_http_request', deed, request);
    await add('file', file, { name: 'Pasco ' + type + ' ' + instrument + ' (' + period + ')', original_url: url });
    await link('deed_has_file', deed, file);
    // County can pair an undated price with its precise instrument. Never
    // manufacture a day or convert a zero-consideration row into a purchase.
    const price = cells.last().text().trim().replace(/[$,]/g, '');
    if (/^\d+(?:\.\d+)?$/.test(price) && Number(price) > 0) {
      const sale = 'sales_history_' + seen.size;
      await add('sales_history', sale, { ownership_transfer_date: null, purchase_price_amount: Number(price) });
      await link('sales_history_has_deed', sale, deed);
    }
  }
}

function emptyStructure() {
  return {
    architectural_style_type: null, attachment_type: null, exterior_wall_material_primary: null,
    exterior_wall_material_secondary: null, exterior_wall_condition: null, exterior_wall_insulation_type: null,
    flooring_material_primary: null, flooring_material_secondary: null, subfloor_material: null,
    flooring_condition: null, interior_wall_structure_material: null, interior_wall_surface_material_primary: null,
    interior_wall_surface_material_secondary: null, interior_wall_finish_primary: null, interior_wall_finish_secondary: null,
    interior_wall_condition: null, roof_covering_material: null, roof_underlayment_type: null,
    roof_structure_material: null, roof_design_type: null, roof_condition: null,
    roof_age_years: null, gutters_material: null, gutters_condition: null,
    roof_material_type: null, foundation_type: null, foundation_material: null,
    foundation_waterproofing: null, foundation_condition: null, ceiling_structure_material: null,
    ceiling_surface_material: null, ceiling_insulation_type: null, ceiling_height_average: null,
    ceiling_condition: null, exterior_door_material: null, interior_door_material: null,
    window_frame_material: null, window_glazing_type: null, window_operation_type: null,
    window_screen_material: null, primary_framing_material: null, secondary_framing_material: null,
    structural_damage_indicators: null,
  };
}

function emptyUtility() {
  return {
    cooling_system_type: null, heating_system_type: null, public_utility_type: null,
    sewer_type: null, water_source_type: null, plumbing_system_type: null,
    plumbing_system_type_other_description: null, electrical_panel_capacity: null, electrical_wiring_type: null,
    hvac_condensing_unit_present: null, electrical_wiring_type_other_description: null, solar_panel_type: null,
    solar_panel_type_other_description: null, smart_home_features: null, smart_home_features_other_description: null,
    hvac_unit_condition: null, hvac_unit_issues: null,
  };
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

function parsePlat(legal) {
  const match = /^(.+?) PB \d+ PG \d+ BLOCK (\w+) LOT (\w+)(?: OR \d+ PG \d+)?$/i.exec(
    (legal || '').replace(/\s+/g, ' ').trim()
  );
  return match ? { subdivision: match[1], block: match[2], lot: match[3] } : {};
}
