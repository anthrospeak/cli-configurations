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
  await link('property_has_address', 'property', 'normalized_address');
  const survey = /^(\d+)\/(\d+[NS])\/(\d+[EW])$/.exec(text('#lblSTR'));
  await entity('location', {
    section: survey?.[1] ?? null,
    township: survey?.[2] ?? null,
    range: survey?.[3] ?? null,
    block: value('#lblBlock'),
    lot: value('#lblLot'),
  });
  await link('property_has_location', 'property', 'location');

  await entity('parcel', { parcel_identifier: apn });
  await link('property_has_parcel', 'property', 'parcel');

  // The legal description sometimes gives exact lot area alongside rounded acres.
  const legalArea = /\b(\d{1,3}(?:,\d{3})+|\d+) SQ\.? FT\.? (\d+(?:\.\d+)?) AC\.?$/i.exec(property.property_legal_description_text);
  const acres = text('#lblParcelSize').replace(/,/g, '');
  if (/^acres?$/i.test(text('#lblSizeIndicator')) && /^\d+(\.\d+)?$/.test(acres)) {
    const sqft = legalArea && Number(legalArea[1].replace(/,/g, ''));
    const consistent = sqft > 0 && Number(legalArea[2]) === Number(acres) &&
      Math.abs(sqft / 43560 - Number(acres)) <= 0.005;
    const lotAcres = consistent ? sqft / 43560 : Number(acres);
    await entity('lot', {
      lot_size_acre: Number(acres),
      lot_type: lotAcres <= 0 ? null :
        lotAcres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: consistent ? sqft : null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    });
    await link('property_has_lot', 'property', 'lot');
  }

  // Only unambiguous corporate owners. Personal names here are unstructured.
  const owner = value('#lblOwner1');
  if (owner && /^[A-Z0-9 .,'&-]+\b(?:LLC|INC\.?|CORPORATION|LTD\.?)$/i.test(owner)) {
    await entity('company', { name: owner, sunbiz_document_number: null });
    await link('company_has_property', 'company', 'property');
  }

  // Yard items use placeholder dimensions. Only the house describes a building.
  if (singleHome) {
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
    await link('property_has_structure', 'property', 'structure');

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
    await link('property_has_layout', 'property', 'layout');
    await link('layout_has_structure', 'layout', 'structure');
  }
}
