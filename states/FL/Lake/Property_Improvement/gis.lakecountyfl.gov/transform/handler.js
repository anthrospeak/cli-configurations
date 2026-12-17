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
  if (/ROOF/.test(description)) return 'Roofing';
  if (/\b(?:POL|POOL|SPA)\b/.test(description)) return 'PoolSpaInstallation';
  if (/WINDOW|DOOR/.test(description)) return 'ExteriorOpeningsAndFinishes';
  if (/SCREEN|SCRN/.test(description)) return 'ScreenEnclosure';
  if (/HVAC|AIR COND/.test(description)) return 'MechanicalHVAC';
  if (/SOLAR/.test(description)) return 'Solar';
  if (/FENCE/.test(description)) return 'Fencing';
  if (/DEMOL/.test(description)) return 'Demolition';
  if (/^RESIDENTIAL BLDG/.test(category)) return 'ResidentialConstruction';
  if (/^COMMERCIAL BLDG/.test(category)) return 'CommercialConstruction';
  return 'GeneralBuilding';
}

function date(value) {
  return Number.isFinite(value) && value > 0 ? new Date(value).toISOString().slice(0, 10) : null;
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
  const rows = JSON.parse(await readCapture('permits')).features.map((f) => f.attributes);
  const expected = input.captures.request_identifier ?? input.parcel?.parcel_identifier;
  if (
    !id ||
    (expected && expected.replace(/-/g, '').toUpperCase() !== id) ||
    rows.some((p) => p.ParcelNumber !== id || String(p.Altkey) !== key)
  ) {
    throw Error('Lake permit and property card mismatch');
  }
  // The appraiser also uses this layer for sales reviews and inspection tasks.
  const permits = rows
    .filter(
      (p) =>
        /\d/.test(p.BpmtNumber) &&
        date(p.BpmttIssDate) &&
        /^(?:RESIDENTIAL |COMMERCIAL |MISC IMPROVEMENTS|DEMOLITION|SWIMMING POOL|ROOFING)/i.test(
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
  const residence = buildings.length === 1 && summary.length === 1 && built > 0 && area > 0;
  const improvements = permits.map((row) => {
    const completion = date(row.BpmtCmpDate);
    return {
      improvement_type: permitType(String(row.BpmtDescpt || '').toUpperCase(), row.BRDescription),
      improvement_status: completion ? 'Completed' : 'Permitted',
      contractor_type: null,
      completion_date: completion,
      permit_number: row.BpmtNumber.trim(),
      permit_issue_date: date(row.BpmttIssDate),
    };
  });
  // An enclosure permit and the residence are separate improvements.
  // Avoid duplicating a residence already represented by a building permit.
  let house = improvements.findIndex(
    (row) =>
      row.improvement_type === 'ResidentialConstruction' &&
      Number(row.permit_issue_date?.slice(0, 4)) === built,
  );
  if (
    residence &&
    house < 0 &&
    !improvements.some((row) => row.improvement_type === 'ResidentialConstruction')
  ) {
    house = improvements.length;
    improvements.push({
      improvement_type: 'ResidentialConstruction',
      improvement_status: 'Completed',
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
    improvements.push({
      improvement_type: type,
      improvement_status: 'Completed',
      contractor_type: null,
      completion_date: null,
    });
  }
  if (!improvements.length) throw Error('No issued permit or documented residence on Lake parcel');

  const appraiser = await source('appraiser');
  const permitRequest = await source('permits');
  let parcelSource = permitRequest;
  if (!rows.length) {
    const lookup = JSON.parse(await readCapture('parcel'));
    const parcel = lookup.features?.[0]?.attributes;
    if (lookup.features?.length !== 1 || parcel?.ParcelNumber !== id || String(parcel.AltKey) !== key) {
      throw Error('Lake GIS parcel and property card mismatch');
    }
    parcelSource = await source('parcel');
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
  await writeJson('parcel', { parcel_identifier: id });
  await link('parcel_has_source_http_request', 'parcel', parcelSource);
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    ...(residence ? { property_structure_built_year: built, build_status: 'Improved' } : {}),
    property_legal_description_text: field('Property Description:') || null,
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
      if (index < permits.length) await link('property_improvement_has_source_http_request', name, appraiser);
      const buildingNumber = Number(
        buildings
          .children('div')
          .first()
          .text()
          .trim()
          .match(/^Building\s+(\d+)$/i)?.[1],
      );
      await writeJson('layout', {
        ...emptyLayout,
        space_type: 'Building',
        space_type_index: '1',
        building_number: buildingNumber || null,
        built_year: built,
        livable_area_sq_ft: area,
        is_finished: true,
        is_exterior: false,
      });
      await link('property_improvement_has_layout', name, 'layout');
      await link('layout_has_source_http_request', 'layout', appraiser);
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
      if (levels.length) {
        const base = sections
          .filter((r) => /\(FLA\)$/.test(r[0]) && Number(r[2]) === 1)
          .reduce((sum, r) => sum + Number(r[3].replace(/,/g, '')), 0);
        await writeJson('structure', {
          ...emptyStructure,
          number_of_stories: Math.max(...levels),
          ...(base === area ? { finished_base_area: base } : {}),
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
