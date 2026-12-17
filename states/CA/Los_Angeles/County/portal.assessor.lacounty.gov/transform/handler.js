function address(street, city, zip) {
  const parts = String(street || '').trim().toUpperCase().replace(/\./g, '').split(/\s+/);
  const number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APT|STE|#)\s*/, '') : null;
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = direction.test(parts[0]) ? parts.shift() : null;
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffix = ['Ave', 'St', 'Blvd', 'Dr', 'Rd', 'Ct', 'Way', 'Pl', 'Ln', 'Cir', 'Ter', 'Hwy', 'Pkwy', 'Trl']
    .find(s => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  const postal = /^(\d{5})(?:-(\d{4}))?$/.exec(zip);
  return {
    street_number: number, street_pre_directional_text: pre, street_name: parts.join(' ') || null,
    street_suffix_type: suffix || null, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null,
    city_name: city?.toUpperCase().replace(/\s+CA$/, '').trim() || null,
    county_name: 'Los Angeles', state_code: 'CA', country_code: 'US',
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
  };
}

function positiveInteger(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function assessorProperty(parcel) {
  const legal = parcel.LegalDescription?.trim() || null;
  const property = {
    parcel_identifier: parcel.AIN,
    property_legal_description_text: legal,
    property_type: positiveInteger(parcel.SqftMain) ? 'Building' : 'LandParcel',
    property_structure_built_year: positiveInteger(parcel.YearBuilt),
    number_of_units: positiveInteger(parcel.NumOfUnits),
    zoning: parcel.ZoningPDB?.trim() || null,
  };
  if (/family residence|apartment|residential/i.test(parcel.UseType))
    property.property_usage_type = 'Residential';
  if (property.property_structure_built_year && property.property_type === 'Building')
    property.build_status = 'Improved';
  if (parcel.ParcelType === 'Regular Fee Parcel') property.ownership_estate_type = 'FeeSimple';
  if (parcel.UseCode2ndDigit === 'Double, Duplex, or Two Units') property.structure_form = 'Duplex';
  const tract = /^(TRACT\s+(?:NO\.?|#)\s*\d+)\b/i.exec(legal) ||
    /^([A-Z][A-Z .'-]+?)\s+LOT\s+\w+\s+BLK\b/i.exec(legal);
  if (tract) property.subdivision = tract[1];
  return property;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const parcel = JSON.parse(await readCapture('detail')).Parcel;
  const ain = parcel.AIN;
  const request = name => input.captures.captures.find(c => c.name === name).request;
  if (!/^\d{10}$/.test(ain) || request('detail').multiValueQueryString.ain[0] !== ain ||
      (input.parcel && input.parcel.parcel_identifier.replace(/-/g, '') !== ain))
    throw Error('Parcel identity mismatch');

  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const stem = 'source_http_request_' + name;
    await writeJson(stem, request(name));
    if (input.capture_documents?.[name])
      await link('source_http_request_has_source_document', stem, input.capture_documents[name]);
    return stem;
  }

  const detail = await source('detail');
  const property = assessorProperty(parcel);
  await writeJson('property', property);
  await link('property_has_source_http_request', 'property', detail);

  const situs = address(parcel.SitusStreet, parcel.SitusCity, parcel.SitusZipCode);
  await writeJson('normalized_address', situs);
  await link('property_has_address', 'property', 'normalized_address');
  await link('normalized_address_has_source_http_request', 'normalized_address', detail);

  const location = {
    latitude: parcel.Latitude, longitude: parcel.Longitude,
    township: null, range: null, section: null,
    block: /\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)\b/i.exec(parcel.LegalDescription)?.[1] || null,
    lot: /\bLOT\s+([A-Z0-9-]+)\b/i.exec(parcel.LegalDescription)?.[1] || null,
  };
  await writeJson('location', location);
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', detail);
  if (!input.parcel) await writeJson('parcel', { parcel_identifier: ain });
  await link('property_has_parcel', 'property', 'parcel');
  await link('parcel_has_source_http_request', 'parcel', detail);

  const area = positiveInteger(parcel.SqftLot);
  if (area) {
    await writeJson('lot', {
      lot_area_sqft: area, lot_size_acre: area / 43560,
      lot_width_feet: positiveInteger(parcel.LandWidth),
      lot_length_feet: positiveInteger(parcel.LandDepth),
      lot_type: area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      landscaping_features: null, view: null, fencing_type: null, fence_height: null,
      fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    });
    await link('property_has_lot', 'property', 'lot');
    await link('lot_has_source_http_request', 'lot', detail);
  }

  // SqftMain describes the main building, without a heated/gross area split.
  // The assessor's aggregate bath count does not distinguish bathroom types.
  async function layout(type, index, size, year) {
    const name = 'layout_' + type.toLowerCase() + '_' + index;
    await writeJson(name, {
      space_type: type, space_type_index: String(index), size_square_feet: size,
      built_year: year,
      flooring_material_type: null,
      has_windows: null,
      window_design_type: null,
      window_material_type: null,
      window_treatment_type: null,
      is_finished: true,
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
      is_exterior: false,
      pool_condition: null,
      pool_surface_type: null,
      pool_water_quality: null,
    });
    await link('property_has_layout', 'property', name);
    await link('layout_has_source_http_request', name, detail);
    return name;
  }
  const parts = parcel.SubParts?.length ? parcel.SubParts : [parcel];
  let bedrooms = 0;
  for (const [i, part] of parts.entries()) {
    const size = positiveInteger(part.SqftMain);
    if (!size) continue;
    const building = await layout('Building', i + 1, size, positiveInteger(part.YearBuilt));
    const count = positiveInteger(part.NumOfBeds);
    for (let b = 0; b < count; b++) {
      const bedroom = await layout('Bedroom', ++bedrooms, null, null);
      await link('layout_has_layout', building, bedroom);
    }
  }

  const sewer = parcel.LotSewer === 'Y';
  const central = parts.some(part => part.DesignType3rdDigit === 'Central Heat');
  if (sewer || central) {
    await writeJson('utility', {
      public_utility_type: sewer ? 'SewerAvailable' : null,
      heating_system_type: central ? 'Central' : null,
      cooling_system_type: null,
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
    });
    await link('property_has_utility', 'property', 'utility');
    await link('utility_has_source_http_request', 'utility', detail);
  }
}
