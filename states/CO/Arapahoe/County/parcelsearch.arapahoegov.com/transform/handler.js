import * as cheerio from 'cheerio';
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => clean(v).toUpperCase();
const street = (v) => upper(v).replace(/ (?:STE |UNIT |APT |#\s*)/, ' #');
function address(site, city, zip, state = 'CO', county = 'Arapahoe') {
  const parts = street(site).split(' ');
  const number = parts.shift();
  const unit = parts.at(-1)?.startsWith('#') ? parts.pop().slice(1) : null;
  const dir = /^(?:N|E|S|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts.at(-1)) ? parts.pop() : null;
  const suffix =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres'
      .split(' ')
      .find((x) => x.toUpperCase() === parts.at(-1));
  if (suffix) parts.pop();
  const postal = clean(zip).match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !city ||
    !parts.length ||
    parts.some((v) => dir.test(v) || v.includes('#')) ||
    !postal
  )
    throw Error('Ambiguous street address');
  return {
    country_code: 'US',
    state_code: state,
    ...(county ? { county_name: county } : {}),
    city_name: upper(city),
    postal_code: postal[1],
    plus_four_postal_code: postal[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  };
}
function date(s) {
  const m = clean(s).match(/^(\d\d)[\/-](\d\d)[\/-](\d{4})$/);
  if (!m) throw Error('Invalid date');
  const iso = [m[3], m[1], m[2]].join('-');
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid calendar date');
  return iso;
}
function amount(s) {
  const v = clean(s).replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(v)) throw Error('Unexpected number ' + s);
  return Number(v);
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const requests = new Map();
  let seq = 0;
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + ++seq });
  }
  for (const c of captures) {
    if (requests.has(c.name)) throw Error('Duplicate source');
    const key = 'source_http_request_' + requests.size;
    await writeJson(key, c.request);
    requests.set(c.name, key);
  }
  async function entity(type, name, data, ...keys) {
    await writeJson(name, data);
    for (const key of keys) {
      if (!requests.has(key)) throw Error('Missing source ' + key);
      await link(type + '_has_source_http_request', name, requests.get(key));
    }
  }
  const request = (key) => captures.find((c) => c.name === key)?.request;
  const $ = cheerio.load(await readCapture('card'));
  const field = (k) => clean($('#ucParcelHeader_lbl' + k + 'Txt').text());
  const id = field('Ain'),
    pin = field('Pin'),
    site = street(field('SitusAddress')),
    city = upper(field('SitusCity')),
    legal = field('LegalDesc');
  const gis = JSON.parse(await readCapture('gis'));
  const feature = gis.features?.[0],
    row = feature?.attributes;
  if (
    !/^\d{4}-\d{2}-\d-\d{2}-\d{3}$/.test(id) ||
    !/^03\d{7}$/.test(pin) ||
    request('card')?.url !== 'https://parcelsearch.arapahoegov.com/PPINum.aspx' ||
    request('card').multiValueQueryString?.PPINum?.[0] !== id ||
    request('gis')?.url !==
      'https://gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0/query' ||
    request('gis').multiValueQueryString?.where?.[0] !==
      "countyFips='005' AND UPPER(situsAdd)='" +
        upper(field('SitusAddress')).replace(/'/g, "''") +
        "'" ||
    [input.parcel?.parcel_identifier, input.parcel_id, input.captures.request_identifier].some(
      (v) => v != null && v !== id,
    ) ||
    gis.error ||
    gis.exceededTransferLimit ||
    gis.features?.length !== 1 ||
    row?.countyFips !== '005' ||
    row.parcel_id !== id ||
    street(row.situsAdd) !== site ||
    upper(row.sitAddCty) !== city
  )
    throw Error('Parcel or situs mismatch');
  const normalized = address(site, city, row.sitAddZip);
  await entity('normalized_address', 'normalized_address', normalized, 'card', 'gis');
  return {
    $,
    field,
    id,
    pin,
    site,
    city,
    legal,
    row,
    feature,
    normalized,
    entity,
    link,
    request,
    readCapture,
    captures,
    requests,
  };
}

function table($, selector) {
  const rows = [];
  $(selector)
    .first()
    .closest('table')
    .find('tr')
    .each((_, tr) => {
      const cells = [];
      $(tr)
        .children('td')
        .each((_, td) => cells.push(clean($(td).text())));
      if (cells.some(Boolean)) rows.push(cells);
    });
  return rows;
}
async function property(c) {
  const { $, row, legal, field, link, entity, id } = c;
  const buildings = [];
  for (const [_, number, key, value] of table($, '[id*="rptrResdBuild_lblQualityGradeTitle_"]')) {
    if (number) buildings.push({ number: amount(number) });
    if (key && buildings.length) buildings.at(-1)[key] = value;
  }
  const data = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  };
  if (row.subName) data.subdivision = clean(row.subName);
  if (row.zoningCode) data.zoning = clean(row.zoningCode);
  if (field('OwnershipType') === 'Fee Simple Ownership') data.ownership_estate_type = 'FeeSimple';
  if (row.landUseDsc === 'Single Family') data.property_usage_type = 'Residential';
  if (buildings.length) data.build_status = 'Improved';
  if (buildings.length === 1 && /^\d{4}$/.test(buildings[0]['Year Built']))
    data.property_structure_built_year = Number(buildings[0]['Year Built']);
  await entity('property', 'property', data, 'card', 'gis');

  await link('property_has_address', 'property', 'normalized_address');
  await entity(
    'location',
    'location',
    {
      lot: legal.match(/^LOT (\w+)\b/i)?.[1] ?? null,
      block: legal.match(/\bBL(?:OC)?K (\w+)\b/i)?.[1] ?? null,
      township: null,
      range: null,
      section: null,
    },
    'card',
  );
  await link('property_has_location', 'property', 'location');
  return buildings;
}

function transfers($) {
  const records = [];
  for (const cells of table($, '#ucParcelSale_rptrSale_lblBookPageTitle').slice(1)) {
    if (cells.length !== 5) throw Error('Unexpected transfer row');
    const [, ref, day, price] = cells;
    const parts = ref.match(/^([A-Z0-9]+) (\d+)(?: \*Multi Sched)?$/i);
    if (!parts) throw Error('Unexpected assessor book/page');
    const sale = { ownership_transfer_date: date(day) };
    // A multi-schedule transaction has no parcel-specific price.
    if (price && !/Multi Sched/i.test(ref)) sale.purchase_price_amount = amount(price);
    const deed = { book: parts[1], page: parts[2] };
    if (/^[A-Z]\d{3}$/.test(deed.book) && /^\d{4}$/.test(deed.page))
      deed.instrument_number = deed.book + deed.page;
    records.push({ sale, deed });
  }
  return records.sort((a, b) =>
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date),
  );
}

function person(first, last, ...middle) {
  const title = (s) =>
    upper(s)
      .toLowerCase()
      .replace(/(^|[-' ])[a-z]/g, (c) => c.toUpperCase());
  if (
    !first ||
    !last ||
    ![first, last, ...middle].every((x) => /^[a-z]+(?:['-][a-z]+)*\.?$/i.test(x))
  )
    return null;
  return {
    birth_date: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
    first_name: title(first),
    last_name: title(last),
    middle_name: middle.length ? middle.map(title).join(' ') : null,
  };
}

function valuation($) {
  const field = (k) => clean($('#ucParcelValue_lbl' + k).text());
  const title = field('ValueTitle').match(/^(\d{4}) Appraised Value$/);
  if (!title) return null;
  const value = {
    tax_year: Number(title[1]),
    property_market_value_amount: amount(field('ApprTotal')),
    property_land_amount: amount(field('ApprLand')),
    property_building_amount: amount(field('ApprBuilding')),
    property_assessed_value_amount: amount(field('AssdTotal')),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (
    value.property_market_value_amount !==
    value.property_land_amount + value.property_building_amount
  )
    throw Error('Appraisal components disagree');
  return value;
}

async function owners(c) {
  const { field, link, entity } = c;
  const value = field('FullOwnerList');
  if (!value) return;
  const company = /\b(?:LLC|INC|CORP|CORPORATION|LTD|LP)\b/i.test(value);
  const parties = [];
  if (company && !/\b(?:LLC|INC|CORP|LTD|LP)\b.*\b(?:LLC|INC|CORP|LTD|LP)\b/i.test(value))
    parties.push(['company', { name: value, sunbiz_document_number: null }]);
  else if (!company && !/\b(?:TRUST|TRUSTEE|ESTATE|ET AL|AND|JR|SR|III)\b/i.test(value)) {
    for (const owner of value.split(/,\s*/)) {
      const [last, first, ...middle] = owner.split(' ');
      const data = person(first, last, ...middle);
      if (data) parties.push(['person', data]);
    }
  }
  const csz = upper(field('OwnerCSZ')).match(/^(.+), ([A-Z]{2}) (\d{5}(?:-\d{4})?)$/);
  const line = field('OwnerAddress');
  const mail =
    csz && parties.length && /^\d+ /.test(line)
      ? address(line, csz[1], csz[3], csz[2], null)
      : null;
  if (mail) await entity('normalized_address', 'normalized_address_mail', mail, 'card');
  for (const [i, [type, party]] of parties.entries()) {
    const key = type + '_' + i;
    await entity(type, key, party, 'card');
    await link(type + '_has_property', key, 'property');
    if (mail) await link(type + '_has_mailing_address', key, 'normalized_address_mail');
  }
}
async function building(c, b) {
  const { entity, link, $ } = c;
  const rows = table($, '#tblAreasResidential').filter((r) => r.length === 4);
  const area = (label) =>
    rows.filter((r) => r[2] === label).reduce((sum, r) => sum + amount(r[3]), 0);
  const structure = {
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
    number_of_buildings: 1,
  };
  const stories = b.Architectural?.match(/^(\d+(?:\.5)?) Story/i);
  if (stories) structure.number_of_stories = Number(stories[1]);
  if (/Ranch/i.test(b.Architectural)) structure.architectural_style_type = 'Ranch';
  if (/Composition Shingle/i.test(b.Roof)) structure.roof_material_type = 'Composition';
  if (/Concrete\/Bartile/i.test(b.Roof)) {
    structure.roof_material_type = 'Concrete';
    structure.roof_covering_material = 'Concrete Tile';
  }
  if (/Wood Siding/i.test(b['Exterior Wall']))
    structure.exterior_wall_material_primary = 'Wood Siding';
  const first = area('First Floor'),
    upperFloor = area('Second Floor'),
    total = area('Bldg Total Area:');
  if (first && first + upperFloor === total) {
    structure.finished_base_area = first;
    if (upperFloor) structure.finished_upper_story_area = upperFloor;
  }
  const basement = area('Basement Total'),
    finished = area('Basement Finish');
  if (finished > basement) throw Error('Basement breakdown inconsistent');
  if (basement && finished) {
    structure.finished_basement_area = finished;
    structure.unfinished_basement_area = basement - finished;
  }
  await entity('structure', 'structure', structure, 'card');
  await link('property_has_structure', 'property', 'structure');
  const hvac = {
    cooling_system_type: null,
    heating_system_type: null,
    public_utility_type: null,
    sewer_type: null,
    water_source_type: null,
    plumbing_system_type: null,
    plumbing_system_type_other_description: null,
    electrical_panel_capacity: null,
    electrical_wiring_type: null,
    hvac_condensing_unit_present: null,
    electrical_wiring_type_other_description: null,
    solar_panel_type: null,
    solar_panel_type_other_description: null,
    smart_home_features: null,
    smart_home_features_other_description: null,
    hvac_unit_condition: null,
    hvac_unit_issues: null,
  };
  if (b['Heat Method'] === 'Forced Air Unit') hvac.heating_system_type = 'Central';
  if (b['Cool Method'] === 'Central Air') hvac.cooling_system_type = 'CentralAir';
  if (hvac.heating_system_type || hvac.cooling_system_type) {
    await entity('utility', 'utility', hvac, 'card');
    await link('property_has_utility', 'property', 'utility');
  }
  const indices = {};
  const layouts = [];
  function add(type, size, finished, exterior = false, extra = {}) {
    indices[type] = (indices[type] || 0) + 1;
    layouts.push({
      flooring_material_type: null,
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
      space_type_index: String(indices[type]),
      building_number: b.number,
      size_square_feet: size,
      is_finished: finished,
      is_exterior: exterior,
      ...extra,
    });
  }
  if (total)
    add(
      'Living Area',
      total,
      true,
      false,
      /^\d{4}$/.test(b['Year Built']) ? { built_year: Number(b['Year Built']) } : {},
    );
  // A partial basement is not fully finished. Keep measured splits on the structure.
  if (basement) add('Basement', basement, finished === basement);
  if (area('Garden Level Total') && area('Garden Level Total') === area('Garden Level Finish'))
    add('Floor', area('Garden Level Total'), true);
  for (const [, , name, size] of rows) {
    if (['Attached Garage', 'Detached Garage'].includes(name)) add(name, amount(size), false);
    const outside = { 'Covered Porch': 'Porch', Deck: 'Deck', 'Patio slab or Terrace': 'Patio' };
    if (outside[name]) add(outside[name], amount(size), false, true);
  }
  const beds = Number(b.Bedrooms),
    baths = Number(b.Bathrooms);
  if (Number.isInteger(beds) && beds < 100)
    for (let i = 0; i < beds; i++) add('Bedroom', null, true);
  if (Number.isInteger(baths * 2) && baths < 100) {
    for (let i = 1; i <= baths; i++) add('Full Bathroom', null, true);
    if (baths % 1 === 0.5) add('Half Bathroom / Powder Room', null, true);
  }
  for (const [i, data] of layouts.entries()) {
    const key = 'layout_' + i;
    await entity('layout', key, data, 'card');
    await link('property_has_layout', 'property', key);
    await link('layout_has_structure', key, 'structure');
  }
}
export async function handler(args) {
  const c = await context(args);
  const { field, entity, link, id, feature, $ } = c;
  const buildings = await property(c);
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'card', 'gis');
  await link('property_has_parcel', 'property', 'parcel');
  const rings = feature.geometry?.rings;
  if (rings?.length === 1) {
    const polygon = rings[0].map(([longitude, latitude]) => ({ longitude, latitude }));
    if (polygon.length < 4 || JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)))
      throw Error('Invalid parcel ring');
    await entity('geometry', 'geometry', { polygon }, 'gis');
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  const acres = Number(field('Acreage'));
  if (acres > 0) {
    await entity(
      'lot',
      'lot',
      {
        lot_length_feet: null,
        lot_width_feet: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560),
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      },
      'card',
    );
    await link('property_has_lot', 'property', 'lot');
  }
  await owners(c);
  if (buildings.length === 1) await building(c, buildings[0]);
  const assessment = valuation($);
  if (assessment) {
    await entity('tax', 'tax', assessment, 'card');
    await link('property_has_tax', 'property', 'tax');
  }
  for (const [i, { sale, deed }] of transfers($).entries()) {
    const key = 'sales_history_' + i;
    await entity('sales_history', key, sale, 'card');
    await entity('deed', 'deed_' + i, deed, 'card');
    await link('property_has_sales_history', 'property', key);
    await link('sales_history_has_deed', key, 'deed_' + i);
  }
}
