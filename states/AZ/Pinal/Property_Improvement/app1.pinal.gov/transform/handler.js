import * as cheerio from 'cheerio';

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('parcel-detail'));
  const text = selector => $(selector).text().trim();
  const apn = text('#lblParcelNum').replace(/-/g, '').toUpperCase();
  const request = input.captures.captures.find(c => c.name === 'parcel-detail').request;
  if (!apn || apn !== request.multiValueQueryString?.parcel_ID?.[0]) {
    throw Error('Assessor parcel differs from the request');
  }

  const link = (type, from, to) => writeRelationship({
    type, from, to, name: 'relationship_' + from + '_' + to,
  });
  await writeJson('source_http_request', request);
  const document = input.capture_documents?.['parcel-detail'];
  if (document) await link('source_http_request_has_source_document', 'source_http_request', document);

  async function entity(type, data, name = type) {
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, 'source_http_request');
  }

  const items = [];
  $('#gvImps tr').each((_, row) => {
    const cells = $(row).find('td');
    if (cells.length === 6) items.push({
      number: cells.eq(0).text().trim(),
      item: cells.eq(1).text().trim(),
      year: cells.eq(2).text().trim(),
      stories: cells.eq(4).text().trim(),
      area: cells.eq(5).text().trim().replace(/,/g, ''),
    });
  });
  const building = items.find(({ item }) => /single family residential|apartment|duplex|commercial building/i.test(item));
  const value = selector => /^(N\/A|Not Given|)$/i.test(text(selector)) ? null : text(selector);
  const property = {
    parcel_identifier: apn,
    property_type: building ? 'Building' : 'LandParcel',
    property_legal_description_text: value('#lblPropDesc'),
    subdivision: value('#lblSubdivision'),
  };
  if (building && /^\d{4}$/.test(building.year) && Number(building.year) > 0) {
    property.property_structure_built_year = Number(building.year);
  }
  if (building && /residential|apartment|duplex/i.test(building.item)) property.property_usage_type = 'Residential';
  // Only count a sole dwelling when the remaining rows are yard work.
  // The subdivision's UNIT label is not a count of dwelling units.
  const singleHome = building?.item === 'Single Family Residential' &&
    items.every(row => row === building || row.item === 'Residential Yard Improvements');
  if (singleHome) property.number_of_units = 1;
  const assessmentYear = Number(text('#ddlTaxYear option[selected]'));
  const establishedHome = singleHome && property.property_structure_built_year < assessmentYear &&
    /^\d+$/.test(building.area) && Number(building.area) > 1 &&
    /-(?:Owner Occupied|Rental) Residential$/i.test(text('#lblLandLegalClass'));
  if (establishedHome) property.build_status = 'Improved';
  await entity('property', property);

  // The situs and mailing addresses can differ. Only read the situs.
  const situs = text('#lblPropAddress').toUpperCase().replace(/\s+/g, ' ');
  const parts = /^(.+?),? AZ (\d{5})(?:-(\d{4}))?$/.exec(situs);
  if (!parts) throw Error('No Pinal situs address with Arizona ZIP');
  const address = {
    city_name: null,
    county_name: 'Pinal',
    country_code: 'US',
    state_code: 'AZ',
    postal_code: parts[2],
    plus_four_postal_code: parts[3] || null,
    street_number: null,
    street_name: null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    street_suffix_type: null,
    unit_identifier: null,
    route_number: null,
  };
  const street = /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?(.+?) (DR|RD|LN|AVE|ST|TRL|CT|CIR|HWY|BLVD|PL|WAY|PKWY|TER|LOOP|PATH|RUN|SQ|PASS)\b(?: ([NS][EW]?|[EW]))?(?: (?:#|UNIT |APT |STE )([\w-]+))?,? ([A-Z '-]+)$/.exec(parts[1]);
  if (street && !/\b(?:[NS][EW]?|[EW])\b/.test(street[3])) {
    address.street_number = street[1];
    address.street_pre_directional_text = street[2] || null;
    address.street_name = street[3];
    address.street_suffix_type = street[4][0] + street[4].slice(1).toLowerCase();
    address.street_post_directional_text = street[5] || null;
    address.unit_identifier = street[6] || null;
    address.city_name = street[7].trim();
  }
  await entity('normalized_address', address);

  // These are numbered assessor improvements. Their numbers are not
  // permit IDs, and a construction year is not an exact completion date.
  const types = {
    'Single Family Residential': 'ResidentialConstruction',
    'Residential Yard Improvements': 'SiteDevelopment',
    'Commercial Yard Improvements': 'SiteDevelopment',
    'Commercial Building': 'CommercialConstruction',
    'Swimming Pool': 'PoolSpaInstallation',
    'Mobile Home': 'MobileHomeRV',
    'Detached Garage': 'GeneralBuilding',
  };
  const improvements = items.filter(({ number, item }) => /^\d+$/.test(number) && Object.hasOwn(types, item));
  if (!improvements.length) throw Error('No recognized assessor improvements');
  await entity('parcel', { parcel_identifier: apn });
  for (const { number, item, year } of improvements) {
    const name = 'property_improvement_' + number;
    // A prior construction year in the assessor's existing improvements
    // inventory supports completed work, without implying a closed permit.
    const constructed = establishedHome && /^[1-9]\d{3}$/.test(year) && Number(year) < assessmentYear;
    await entity('property_improvement', {
      improvement_type: types[item],
      improvement_status: constructed ? 'Completed' : null,
      completion_date: null,
      contractor_type: null,
    }, name);
    await link('property_has_property_improvement', 'property', name);
    // The group permits only one direct parcel and address edge.
    if (number === improvements[0].number) {
      await link('parcel_has_property_improvement', 'parcel', name);
      await link('property_improvement_has_address', name, 'normalized_address');
    }
  }

  // Yard items use placeholder dimensions. Only the house describes a building.
  if (singleHome && /^\d+$/.test(building.number)) {
    const parent = 'property_improvement_' + building.number;
    await entity('structure', {
      number_of_buildings: 1,
      number_of_stories: /^\d+(?:\.\d+)?$/.test(building.stories) && Number(building.stories) > 0
        ? Number(building.stories) : null,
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
    await link('property_improvement_has_structure', parent, 'structure');

    // A residential assessment and a constructed dwelling support a finished
    // building. Total building area is not necessarily heated or livable area.
    if (!establishedHome) return;
    await entity('layout', {
      space_type: 'Building',
      space_type_index: '1',
      is_finished: true,
      is_exterior: false,
      built_year: property.property_structure_built_year,
      total_area_sq_ft: Number(building.area),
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
    });
    await link('property_improvement_has_layout', parent, 'layout');
  }
}
