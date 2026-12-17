import { load } from 'cheerio';

const emptyLayout = {
  space_type: null,
  space_type_index: null,
  flooring_material_type: null,
  size_square_feet: null,
  has_windows: null,
  window_design_type: null,
  window_material_type: null,
  window_treatment_type: null,
  is_finished: null,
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
  is_exterior: null,
  pool_condition: null,
  pool_surface_type: null,
  pool_water_quality: null,
};
const emptyStructure = {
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
};
const emptyUtility = {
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

// The request identifies the capture. Parcel facts must agree in both response bodies.
function verifyRequest(input, name, id, key) {
  const matches = input.captures.captures.filter((c) => c.name === name);
  const request = matches[0]?.request;
  const urls = {
    appraiser: 'https://www.lakecopropappr.com/property-details.aspx',
    parcel: 'https://gis.lakecountyfl.gov/lakegis/rest/services/InteractiveMap/MapServer/20/query',
    permits:
      'https://gis.lakecountyfl.gov/lakegis/rest/services/PropertyAppraiser/PermitMap_Working/MapServer/1/query',
  };
  const query = request?.multiValueQueryString;
  const values = name === 'appraiser' ? query?.AltKey : query?.where;
  if (
    matches.length !== 1 ||
    request?.method !== 'GET' ||
    request.url !== urls[name] ||
    !Array.isArray(values) ||
    values.length !== 1 ||
    values[0] !== (name === 'appraiser' ? key : "ParcelNumber='" + id + "'")
  )
    throw Error('Mismatched Lake source request for ' + name);
}

function readSitus($) {
  const situs = $('td.property_field')
    .filter((_, el) => $(el).text().trim() === 'Property Location:')
    .next();
  const parts = (situs.html() || '')
    .split(/<br\s*\/?>/i)
    .map((line) => load(line).text().trim().toUpperCase().replace(/\s+/g, ' '))
    .filter(Boolean);
  const city = parts[1]?.match(/^([A-Z][A-Z .'\-]*?),?\s+FL,?\s*(\d{5})(?:-(\d{4}))?$/);
  if (situs.length !== 1 || parts.length !== 2 || !city)
    throw Error('Expected one Florida property location with city and ZIP');
  const tokens = parts[0].replace(/#(?=[A-Z0-9])/g, '# ').split(' ');
  const number = tokens.shift();
  const marker = /^(?:UNIT|APT|APARTMENT|SUITE|STE|#|BLDG|LOT|NO)\.?$/;
  const unitAt = tokens.findIndex((t, i) => i > 0 && marker.test(t));
  let unit = unitAt > 0 ? tokens.splice(unitAt).slice(1).join(' ') : null;
  // Only use a bare trailing identifier when the legal description corroborates it.
  const legal = $('td.property_field')
    .filter((_, el) => $(el).text().trim() === 'Property Description:')
    .next()
    .text()
    .toUpperCase();
  const condo = /\b(?:CONDO|CONDOMINIUM)\b/.test(legal);
  const units = [...legal.matchAll(/\bUNIT\s+(?:NO\.?\s+|#\s*)?([A-Z0-9-]*\d[A-Z0-9-]*)\b/g)];
  if (condo && units.length) {
    if (!unit && tokens.at(-1) === units[0][1]) unit = tokens.pop();
    if (units.some((m) => m[1] !== unit)) throw Error('Condominium unit and property location disagree');
  }
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/;
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const post = tokens.length > 1 && dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Pt Rd Sq St Ter Trl Way Path Run Cv Aly Bnd Xing Lndg Trce Pass Cres Rdg Gln Walk Vw Grv Holw Plz'.split(
      ' ',
    );
  if (
    !unit &&
    tokens.length > 2 &&
    /^\d+[A-Z]?$/.test(tokens.at(-1)) &&
    suffixes.some((s) => s.toUpperCase() === tokens.at(-2)) &&
    !/^(?:STATE|COUNTY|US) (?:ROAD|RD|HIGHWAY|HWY) /.test(tokens.join(' '))
  )
    throw Error('Ambiguous trailing Lake unit');
  const suffix = suffixes.find((s) => tokens.length > 1 && s.toUpperCase() === tokens.at(-1));
  if (suffix) tokens.pop();
  const street = tokens.join(' ');
  if (
    !/^[1-9]\d*[A-Z]?(?:-\d+)?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|REDACTED|PO BOX|NO ADDRESS|VACANT LAND)\b/.test(street) ||
    (unitAt > 0 && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))
  )
    throw Error('Incomplete or ambiguous Lake property street or unit');
  return {
    country_code: 'US',
    state_code: 'FL',
    county_name: 'Lake',
    city_name: city[1],
    postal_code: city[2],
    plus_four_postal_code: city[3] || null,
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
  };
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = load(await readCapture('appraiser'));
  const field = (label) =>
    $('td.property_field')
      .filter((_, el) => $(el).text().trim() === label)
      .next()
      .text()
      .trim();
  const id = field('Parcel Number:').replace(/-/g, '');
  const key = field('Alternate Key:');
  const selector = input.captures.request_identifier;
  if (
    !/^\d{6}[A-Z0-9]{12}$/.test(id) ||
    !/^\d+$/.test(key) ||
    (selector != null && selector.replace(/-/g, '').toUpperCase() !== id)
  )
    throw Error('Invalid Lake appraiser identity');
  verifyRequest(input, 'appraiser', id, key);
  const address = readSitus($);
  verifyRequest(input, 'parcel', id, key);
  const lookup = JSON.parse(await readCapture('parcel'));
  const parcel = lookup.features?.[0]?.attributes;
  if (
    lookup.error ||
    lookup.exceededTransferLimit ||
    !Array.isArray(lookup.features) ||
    lookup.features.length !== 1 ||
    parcel?.ParcelNumber !== id ||
    parcel.AltKey !== key
  )
    throw Error('Lake GIS and appraiser parcel identifiers must match');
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
    property_legal_description_text: /^(?:--|N\/A|UNKNOWN)?$/i.test(field('Property Description:'))
      ? null
      : field('Property Description:'),
    // The query returns a parcel. A separately described condominium unit is more specific.
    property_type:
      address.unit_identifier && /\b(?:CONDO|CONDOMINIUM)\b/i.test(field('Property Description:'))
        ? 'Unit'
        : 'LandParcel',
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

  // The roll prints surname first. Only the lead owner in a shared line
  // has an explicit surname. Do not expand "et al" or a spouse's initial.
  const owner = field('Name:').trim().replace(/\s+/g, ' ');
  if (/\b(?:LLC|INC|CORPORATION|CORP|LLP|LTD)\.?$/i.test(owner) && !/\b(?:TRUSTEE|ET AL)\b/i.test(owner)) {
    await writeJson('company', { name: owner, sunbiz_document_number: null });
    await link('company_has_property', 'company', 'property');
    await link('company_has_source_http_request', 'company', appraiser);
  } else if (
    !/\b(?:TRUST|TRUSTEE|TR|ESTATE|INC|LLC|CORP|LTD|BANK|FAMILY|ASSOCIATION|JR|SR|II|III)\b/i.test(owner)
  ) {
    const primary = owner.split(/\s+&\s+|\s+ET AL\b/i)[0];
    const match = primary.match(/^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]))?$/);
    if (match) {
      const title = (s) => s[0] + s.slice(1).toLowerCase();
      await writeJson('person', {
        first_name: title(match[2]),
        last_name: title(match[1]),
        middle_name: match[3] || null,
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      });
      await link('person_has_property', 'person', 'property');
      await link('person_has_source_http_request', 'person', appraiser);
    }
  }

  await writeJson('normalized_address', address);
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
  await writeJson('parcel', { parcel_identifier: id });
  await link('property_has_parcel', 'property', 'parcel');
  await link('parcel_has_source_http_request', 'parcel', gis);

  if (Number.isFinite(parcel.Acres) && parcel.Acres > 0) {
    // A partial frontage line on a mixed (e.g. upland/wetland) parcel
    // does not establish the whole parcel's dimensions.
    const lines = $('#cphMain_gvLandData tr')
      .toArray()
      .map(cells)
      .filter((row) => row.length === 9);
    const dimensions =
      lines.length === 1 && lines[0][6] === 'FD' && /^\d+$/.test(lines[0][2]) && /^\d+$/.test(lines[0][3]);
    await writeJson('lot', {
      lot_size_acre: parcel.Acres,
      lot_type: parcel.Acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: dimensions ? Number(lines[0][3]) || null : null,
      lot_width_feet: dimensions ? Number(lines[0][2]) || null : null,
      lot_area_sqft: Math.round(parcel.Acres * 43560) || null,
      landscaping_features: null,
      view: /\bLAKEFRONT\b/i.test(parcel.LandUseDescription) ? 'Waterfront' : null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    });
    await link('property_has_lot', 'property', 'lot');
    await link('lot_has_source_http_request', 'lot', gis);
    if (dimensions) await link('lot_has_source_http_request', 'lot', appraiser);
  }
  function cells(row) {
    return $(row)
      .children('td')
      .toArray()
      .map((el) => $(el).text().trim());
  }
  const integer = (value) => (/^\d[\d,]*$/.test(value) ? Number(value.replace(/,/g, '')) : null);
  const counts = new Map();
  let sequence = 0;
  async function space(type, finished, exterior, details, parent) {
    const index = (counts.get(type) || 0) + 1;
    counts.set(type, index);
    const key = 'layout_' + ++sequence;
    await writeJson(key, {
      ...emptyLayout,
      space_type: type,
      space_type_index: String(index),
      is_finished: finished,
      is_exterior: exterior,
      ...details,
    });
    await link('property_has_layout', 'property', key);
    await link('layout_has_source_http_request', key, appraiser);
    if (parent) await link('layout_has_layout', parent, key);
    return key;
  }
  const sectionKinds = {
    FLA: ['Living Area', true, false],
    OPF: ['Open Porch', true, true],
    EPF: ['Enclosed Porch', true, true],
    SPF: ['Screened Porch', true, true],
    SPU: ['Screened Porch', false, true],
  };
  const buildings = $('.property_building').toArray();
  const extras = $('#cphMain_gvImprovements tr')
    .toArray()
    .map(cells)
    .filter((row) => row.length === 6);

  for (const el of buildings) {
    const b = $(el);
    const summary = b.find('.property_building_summary');
    if (summary.length !== 1 || !b.find('table[title="Residential Building Characteristics"]').length)
      continue;
    const text = summary.text().replace(/\s+/g, ' ');
    const building_number = integer(
      b
        .children('div')
        .first()
        .text()
        .trim()
        .match(/^Building\s+(\d+)$/i)?.[1],
    );
    const built_year = integer(text.match(/Year Built:\s*(\d{4})\b/i)?.[1]);
    const livable_area_sq_ft = integer(text.match(/Total Living Area:\s*([\d,]+)/i)?.[1]);
    if (!building_number || !livable_area_sq_ft || !/FINISHED LIVING AREA\s*\(FLA\)/i.test(b.text()))
      continue;
    const key = await space('Building', true, false, {
      building_number,
      built_year: built_year || null,
      livable_area_sq_ft,
    });
    for (const [type, m] of [
      ['Bedroom', /Bedrooms:\s*(\d+)/i],
      ['Full Bathroom', /Full Bathrooms:\s*(\d+)/i],
      ['Half Bathroom / Powder Room', /Half Bathrooms:\s*(\d+)/i],
    ]) {
      const count = integer(text.match(m)?.[1]);
      if (count > 100) throw Error('Unexpected Lake residential room count');
      for (let n = 0; n < count; n++) await space(type, true, false, { building_number }, key);
    }
    const stories = [];
    let finishedBase = 0;
    for (const row of b.find('table[id*="gvBuildingSections"] tr').toArray()) {
      const [label, , levels, area] = cells(row);
      const code = label?.match(/\(([A-Z]+)\)$/)?.[1];
      const size_square_feet = integer(area);
      if (!sectionKinds[code] || !size_square_feet) continue;
      const [type, finished, exterior] = sectionKinds[code];
      const story = Number(levels);
      if (story > 0) stories.push(story);
      if (code === 'FLA' && story === 1) finishedBase += size_square_feet;
      await space(type, finished, exterior, { building_number, size_square_feet }, key);
    }
    if (stories.length) {
      const name = 'structure_' + building_number;
      await writeJson(name, {
        ...emptyStructure,
        number_of_stories: Math.max(...stories),
        ...(finishedBase === livable_area_sq_ft ? { finished_base_area: finishedBase } : {}),
      });
      await link('layout_has_structure', key, name);
      await link('structure_has_source_http_request', name, appraiser);
      if (buildings.length === 1) await link('property_has_structure', 'property', name);
    }
    if (/Central A\/C:\s*Yes\b/i.test(text)) {
      const name = 'utility_' + building_number;
      await writeJson(name, { ...emptyUtility, cooling_system_type: 'CentralAir' });
      await link('layout_has_utility', key, name);
      await link('utility_has_source_http_request', name, appraiser);
      if (buildings.length === 1) await link('property_has_utility', 'property', name);
    }
  }
  // The separate miscellaneous roll has its own years and units. Never
  // attach these to a particular house or treat a unit count as area.
  for (const [, label, units, unit, year] of extras) {
    const code = label?.match(/\(([A-Z]+)\d*\)$/)?.[1];
    const kind = {
      UBU: ['Shed', false, true],
      UBF: ['Shed', true, true],
      DGF: ['Detached Garage', true, false],
      UCP: ['Carport', false, true],
      FSP: ['Screened Porch', true, true],
    }[code];
    if (!kind || !integer(year)) continue;
    const [type, finished, exterior] = kind;
    await space(type, finished, exterior, {
      built_year: integer(year),
      size_square_feet: unit === 'SF' ? integer(units) : null,
    });
  }
  const sales = $('#cphMain_gvSalesHistory');
  const headers = sales
    .find('th')
    .toArray()
    .map((el) => $(el).text().trim())
    .join('|');
  if (
    sales.length &&
    !/no sales?|no .*information to display/i.test(sales.text()) &&
    (sales.length !== 1 ||
      headers !== 'Book/Page|Sale Date|Instrument|Qualified/Unqualified|Vacant/Improved|Sale Price')
  )
    throw Error('Ambiguous Lake sales table');
  const rows = sales.find('tr').toArray();
  let count = 0;
  let latest;
  for (const row of rows) {
    const cells = $(row)
      .find('td')
      .toArray()
      .map((td) => $(td).text().trim());
    if (!cells.length || (cells.length === 1 && /no sales?|no .*information to display/i.test(cells[0])))
      continue;
    const match = cells[1]?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!match || cells.length !== 6) throw Error('Unexpected Lake sale date or columns');
    const date = [match[3], match[1].padStart(2, '0'), match[2].padStart(2, '0')].join('-');
    if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
      throw Error('Invalid Lake transfer date');
    const sale = { ownership_transfer_date: date };
    if (/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?$/.test(cells[5]))
      sale.purchase_price_amount = Number(cells[5].replace(/[$,]/g, ''));
    const name = 'sales_history_' + ++count;
    await writeJson(name, sale);
    // A book/page is an instrument identifier even when several transfers
    // have the same date and consideration.
    const ref = cells[0].match(/^(\d+)\s*\/\s*(\d+)$/);
    if (ref) {
      const deed = 'deed_' + count;
      const kind = {
        'Warranty Deed': 'Warranty Deed',
        'Quit Claim Deed': 'Quitclaim Deed',
        'Tax Deed': 'Tax Deed',
        'Special Warranty Deed': 'Special Warranty Deed',
      }[cells[2]];
      await writeJson(deed, { book: ref[1], page: ref[2], ...(kind ? { deed_type: kind } : {}) });
      await link('sales_history_has_deed', name, deed);
      await link('deed_has_source_http_request', deed, appraiser);
    }
    const href = $(row).find('a').first().attr('href');
    const url = href?.match(
      /^https:\/\/officialrecords\.lakecountyclerk\.org\/Details\/GetDocumentByBookPage\/O\/(\d+)\/(\d+)$/i,
    );
    if (url && (!ref || ref[1] !== url[1] || ref[2] !== url[2]))
      throw Error('Conflicting clerk sale reference');
    if (ref && url && ref[1] === url[1] && ref[2] === url[2]) {
      const file = 'file_' + count;
      await writeJson(file, { name: cells[2] + ' ' + cells[0], original_url: href });
      await link('deed_has_file', 'deed_' + count, file);
      await link('file_has_source_http_request', file, appraiser);
    }
    if (!latest || latest.date < date) latest = { date, name };
    await link('sales_history_has_source_http_request', name, appraiser);
  }

  // Keep the same primary transfer as Sales History. Each deed remains independently linked.
  if (latest) await link('property_has_sales_history', 'property', latest.name);

  // County supports the jurisdiction breakdown and multiple exemptions per jurisdiction.
  {
    // Only working assessment values. No bill, inferred exemptions or cap losses.
    const table = $('#cphMain_gvEstTax');
    const headers = table
      .find('th')
      .toArray()
      .map((el) => $(el).text().trim())
      .join('|');
    const years = [
      ...$('#estTaxes')
        .text()
        .matchAll(/Values shown are\s+(\d{4})\s+Working Values/gi),
    ];
    const year = years.length === 1 ? years[0][1] : null;
    if (
      table.length &&
      (table.length !== 1 ||
        headers !== 'Tax Authority|Market Value|Assessed Value|Taxable Value|Millage|Estimated Taxes')
    )
      throw Error('Ambiguous Lake assessment table');
    const rows = $('#cphMain_gvEstTax tr')
      .toArray()
      .map((tr) =>
        $(tr)
          .find('td')
          .toArray()
          .map((td) => $(td).text().trim()),
      );
    const countyRows = rows.filter((row) => /^LAKE COUNTY BCC GENERAL FUND$/i.test(row[0]));
    const county = countyRows.length === 1 && countyRows[0].length === 6 ? countyRows[0] : null;
    if (!year || !county) return;

    function amount(value) {
      if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(value)) throw Error('Invalid appraiser amount');
      const cleaned = value.replace(/[$,]/g, '');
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
    const districts = rows.filter((r) => r.length === 6 && r[0] && r[1].startsWith('$'));
    const hospital = districts.find((r) => /HOSPITAL DIST/i.test(r[0]));
    if (hospital) tax.hospital_taxable_value_amount = amount(hospital[3]);
    const special = districts.filter((r) => /WATER AUTHORITY|WATER MGMT DIST|\bMSTU\b/i.test(r[0]));
    if (special.length && special.every((r) => r[3] === special[0][3]))
      tax.special_district_taxable_value_amount = amount(special[0][3]);
    const land = $('#cphMain_gvLandData tr')
      .toArray()
      .map((tr) => $(tr).children('td'))
      .filter((row) => row.length === 9);
    if (land.length)
      tax.property_land_amount = land.reduce((sum, row) => sum + amount(row.eq(8).text().trim()), 0);
    const values = $('.property_building')
      .toArray()
      .map(
        (el) =>
          $(el)
            .text()
            .match(/Building Value:\s*(\$[\d,.]+)/i)?.[1],
      );
    if (values.length && values.every(Boolean)) {
      tax.property_building_amount = values.reduce((sum, v) => sum + amount(v), 0);
    }
    if (districts.length && districts.every((r) => r[3] === county[3]))
      tax.property_taxable_value_amount = amount(county[3]);
    function category(name) {
      if (/^CITY OF /i.test(name)) return 'Municipal';
      if (/^SCHOOL BOARD/i.test(name)) return 'School Board';
      if (/HOSPITAL DIST/i.test(name)) return 'Hospital District';
      if (/WATER AUTHORITY|WATER MGMT DIST/i.test(name)) return 'Water District';
      if (/^LAKE COUNTY\b/i.test(name)) return 'County';
      return null;
    }
    await writeJson('tax', tax);

    await link('property_has_tax', 'property', 'tax');
    await link('tax_has_source_http_request', 'tax', appraiser);
    for (const [i, row] of districts.entries()) {
      const key = 'tax_jurisdiction_' + (i + 1);
      await writeJson(key, { jurisdiction_name: row[0], jurisdiction_type: category(row[0]) });
      await link('tax_has_tax_jurisdiction', 'tax', key);
      await link('tax_jurisdiction_has_source_http_request', key, appraiser);
    }
  }
}
