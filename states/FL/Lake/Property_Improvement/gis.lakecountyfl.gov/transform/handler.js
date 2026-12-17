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

function permitType(description, category) {
  if (/^DEMOLITION/.test(category)) return 'Demolition';
  if (/^RESIDENTIAL BLDG/.test(category)) return 'ResidentialConstruction';
  if (/^NEW COMMERCIAL/.test(category)) return 'CommercialConstruction';
  if (/ROOF/.test(description)) return 'Roofing';
  if (/\b(?:POL|POOL|SPA)\b/.test(description)) return 'PoolSpaInstallation';
  if (/WINDOW|DOOR/.test(description)) return 'ExteriorOpeningsAndFinishes';
  if (/SCREEN|SCRN/.test(description)) return 'ScreenEnclosure';
  if (/HVAC|AIR COND/.test(description)) return 'MechanicalHVAC';
  if (/SOLAR/.test(description)) return 'Solar';
  if (/FENCE/.test(description)) return 'Fencing';
  if (/DEMOL/.test(description)) return 'Demolition';
  return null;
}

function date(value) {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value <= 0 || !Number.isFinite(new Date(value).getTime()))
    throw Error('Invalid Lake permit date');
  return new Date(value).toISOString().slice(0, 10);
}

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
  verifyRequest(input, 'permits', id, key);
  const result = JSON.parse(await readCapture('permits'));
  if (result.error || result.exceededTransferLimit || !Array.isArray(result.features))
    throw Error('Incomplete Lake permit response');
  const rows = result.features.map((f) => f.attributes);
  if (rows.some((p) => p?.ParcelNumber !== id || p.Altkey !== key))
    throw Error('Lake permit and property card mismatch');
  if (!rows.length) {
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
  }
  // The appraiser also uses this layer for sales reviews and inspection tasks.
  const permits = rows
    .filter(
      (p) =>
        typeof p.BpmtNumber === 'string' &&
        /\d/.test(p.BpmtNumber) &&
        date(p.BpmttIssDate) &&
        /^(?:RESIDENTIAL (?:ADDS|BLDG)|COMMERCIAL - OTHER|NEW COMMERCIAL|MISC IMPROVEMENTS|DEMOLITION)\b/i.test(
          p.BRDescription,
        ),
    )
    .sort((a, b) => b.BpmttIssDate - a.BpmttIssDate || a.BpmtNumber.localeCompare(b.BpmtNumber));

  // Use the appraiser's existing residence only when the card documents a
  // single residential building with a year built and positive living area.
  // A year alone is neither a permit nor an exact completion date.
  const buildings = $('.property_building').filter(
    (_, el) => $(el).find('table[title="Residential Building Characteristics"]').length > 0,
  );
  const summary = buildings.find('.property_building_summary');
  const built = Number(summary.text().match(/Year Built:\s*(\d{4})\b/i)?.[1]);
  const area = Number(
    summary
      .text()
      .match(/Total Living Area:\s*([\d,]+)/i)?.[1]
      .replace(/,/g, ''),
  );
  const residence =
    $('.property_building').length === 1 &&
    buildings.length === 1 &&
    summary.length === 1 &&
    built > 0 &&
    area > 0 &&
    /FINISHED LIVING AREA\s*\(FLA\)/i.test(buildings.text());
  const improvements = permits.map((row) => {
    const printed = /\b(\d{1,6}[A-Z]?)\s+([A-Z][A-Z .'-]*?)\s+(RD|DR|ST|LN|CT|AVE|WAY|LOOP|BLVD)\s*$/i.exec(
      row.BpmtDescpt || '',
    );
    const compact = (value) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (
      printed &&
      (printed[1] !== address.street_number ||
        compact(printed[2]) !== compact((address.street_pre_directional_text || '') + address.street_name) ||
        printed[3].toUpperCase() !== address.street_suffix_type?.toUpperCase())
    )
      throw Error('Printed permit street and Lake situs disagree');
    const completion = date(row.BpmtCmpDate);
    if (completion && row.BpmtCmpDate < row.BpmttIssDate) throw Error('Permit completion precedes issue');
    return {
      improvement_type: permitType(String(row.BpmtDescpt || '').toUpperCase(), row.BRDescription),
      improvement_status: completion ? 'Completed' : 'Permitted',
      contractor_type: null,
      completion_date: completion,
      permit_number: row.BpmtNumber.trim(),
      permit_issue_date: date(row.BpmttIssDate),
    };
  });
  // A shared year does not tie a permit to a specific assessed building.
  let house = -1;
  if (residence && !improvements.some((row) => row.improvement_type === 'ResidentialConstruction')) {
    house = improvements.length;
    improvements.push({
      improvement_type: 'ResidentialConstruction',
      improvement_status: null,
      contractor_type: null,
      completion_date: null,
    });
  }
  // These are assessed, existing assets. The year is not a permit date,
  // and depreciated values are not fees. Only consume known asset codes.
  for (const row of $('#cphMain_gvImprovements tr').toArray()) {
    const cells = $(row)
      .children('td')
      .toArray()
      .map((td) => $(td).text().trim());
    const code = cells[1]?.match(/\(([A-Z]+)\d*\)$/)?.[1];
    const type = {
      UBU: 'GeneralBuilding',
      UBF: 'GeneralBuilding',
      DGF: 'GeneralBuilding',
      UCP: 'GeneralBuilding',
      DOC: 'DockAndShore',
      POL: 'PoolSpaInstallation',
      HTB: 'PoolSpaInstallation',
      FSP: 'ScreenEnclosure',
    }[code];
    if (!type || !/^\d{4}$/.test(cells[4]) || !(Number(cells[2].replace(/,/g, '')) > 0)) continue;
    if (permits.length && improvements.some((item) => item.improvement_type === type)) continue;
    improvements.push({
      improvement_type: type,
      improvement_status: null,
      contractor_type: null,
      completion_date: null,
    });
  }
  if (!improvements.length) throw Error('No issued permit or documented residence on Lake parcel');

  const appraiser = await source('appraiser');
  const permitRequest = await source('permits');
  const parcelSource = rows.length ? permitRequest : await source('parcel');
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

  await writeJson('normalized_address', address);
  await link('normalized_address_has_source_http_request', 'normalized_address', appraiser);
  await writeJson('parcel', { parcel_identifier: id });
  await link('parcel_has_source_http_request', 'parcel', parcelSource);
  await writeJson('property', {
    parcel_identifier: id,
    // The query returns a parcel. A separately described condominium unit is more specific.
    property_type:
      address.unit_identifier && /\b(?:CONDO|CONDOMINIUM)\b/i.test(field('Property Description:'))
        ? 'Unit'
        : 'LandParcel',
    ...(residence ? { property_structure_built_year: built, build_status: 'Improved' } : {}),
    property_legal_description_text: /^(?:--|N\/A|UNKNOWN)?$/i.test(field('Property Description:'))
      ? null
      : field('Property Description:'),
  });
  await link('property_has_source_http_request', 'property', appraiser);
  for (const [index, improvement] of improvements.entries()) {
    const name = 'property_improvement_' + (index + 1);
    await writeJson(name, improvement);
    await link('property_has_property_improvement', 'property', name);
    await link(
      'property_improvement_has_source_http_request',
      name,
      index < permits.length ? permitRequest : appraiser,
    );
    if (residence && index === house) {
      const buildingNumber = Number(
        buildings
          .children('div')
          .first()
          .text()
          .trim()
          .match(/^Building\s+(\d+)$/i)?.[1],
      );
      if (/Central A\/C:\s*Yes\b/i.test(summary.text())) {
        await writeJson('utility', { ...emptyUtility, cooling_system_type: 'CentralAir' });
        await link('property_improvement_has_utility', name, 'utility');
        await link('utility_has_source_http_request', 'utility', appraiser);
      }
      const sections = buildings
        .find('table[id*="gvBuildingSections"] tr')
        .toArray()
        .map((row) =>
          $(row)
            .children('td')
            .toArray()
            .map((td) => $(td).text().trim()),
        )
        .filter((row) => row.length === 4);
      const levels = sections.map((r) => Number(r[2])).filter((n) => n > 0);
      // FLA describes the finished interior living space, not all rooms in the building.
      const finished = sections.filter((r) => /FINISHED LIVING AREA\s*\(FLA\)$/i.test(r[0]));
      const size = (r) => Number(r[3].replace(/,/g, ''));
      if (
        finished.length &&
        finished.every((r) => Number.isInteger(size(r)) && size(r) > 0) &&
        finished.reduce((sum, r) => sum + size(r), 0) === area
      ) {
        await writeJson('layout', {
          ...emptyLayout,
          space_type: 'Living Area',
          space_type_index: '1',
          building_number: buildingNumber || null,
          size_square_feet: area,
          is_finished: true,
          is_exterior: false,
        });
        await link('property_improvement_has_layout', name, 'layout');
        await link('layout_has_source_http_request', 'layout', appraiser);
      }
      if (levels.length) {
        await writeJson('structure', {
          ...emptyStructure,
          number_of_stories: Math.max(...levels),
        });
        await link('property_improvement_has_structure', name, 'structure');
        await link('structure_has_source_http_request', 'structure', appraiser);
      }
    }
    // Only the first improvement can use the two singular relationships.
    if (index === 0) {
      await link('parcel_has_property_improvement', 'parcel', name);
      await link('property_improvement_has_address', name, 'normalized_address');
    }
  }
}
