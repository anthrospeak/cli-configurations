const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
function suffix(text) {
  const value = clean(text);
  const result =
    'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === value);
  if (value && !result) throw Error('Unrecognized street suffix');
  return result ?? null;
}
export async function handler({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures;
  const requests = {};
  let serial = 0;
  for (const capture of captures) {
    const key = 'source_http_request_' + ++serial;
    requests[capture.name] = key;
    await writeJson(key, capture.request);
  }
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  }
  async function add(type, name, data, ...sources) {
    await writeJson(name, data);
    for (const key of sources) await link(type + '_has_source_http_request', name, requests[key]);
  }
  async function layer(name, path, field) {
    const req = captures.find((c) => c.name === name)?.request;
    const data = JSON.parse(await readCapture(name));
    const rows = data.features?.map((f) => f.attributes);
    if (
      !rows?.length ||
      data.error ||
      data.exceededTransferLimit ||
      req?.url !==
        'https://services.arcgis.com/ewjSqmSyHJnkfBLL/ArcGIS/rest/services/' + path + '/query' ||
      req.multiValueQueryString?.where?.length !== 1 ||
      rows.some((r) => req.multiValueQueryString.where[0] !== field + "='" + r[field] + "'")
    )
      throw Error('Invalid or incomplete ' + name + ' selection');
    return rows;
  }
  const parcels = await layer('parcel', 'Parcels_open_data/FeatureServer/0', 'PARCEL');
  const accounts = await layer('account', 'Account_Point_open_data/FeatureServer/0', 'PARCELNO');
  const [p] = parcels,
    [a] = accounts,
    id = p.PARCEL;
  const street = clean([p.STREETNO, p.STREETDIR, p.STREETNAME, p.STREETSUF].join(' '));
  if (
    parcels.length !== 1 ||
    accounts.length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{12}$/.test(id) ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier, input.parcel_id].some(
      (x) => x != null && x !== id,
    ) ||
    a.PARCELNO !== id ||
    a.ACCOUNTNO !== p.ACCOUNTNO ||
    clean(a.PROPERTYADDRESS) !== street ||
    clean(a.PROPERTYCITY) !== clean(p.LOCCITY) ||
    clean(p.SITUS) !== street + ' ' + clean(p.LOCCITY) ||
    clean(p.STREETALP) ||
    clean(p.MHSPACE) ||
    clean(p.AddressPre) ||
    clean(a.LOT) !== clean(p.LOT) ||
    (clean(a.BLOCK) || 'NONE') !== (clean(p.BLOCK) || 'NONE')
  )
    throw Error('Parcel, account or situs mismatch');
  const address = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Weld',
    city_name: clean(p.LOCCITY),
    street_number: clean(p.STREETNO),
    street_pre_directional_text: clean(p.STREETDIR) || null,
    street_name: clean(p.STREETNAME),
    street_suffix_type: suffix(p.STREETSUF),
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    postal_code: null,
    plus_four_postal_code: null,
  };
  // A mailing ZIP applies only when the entire mailing street and city equal the situs.
  if (
    clean(p.ADDRESS1) === street &&
    !clean(p.ADDRESS2) &&
    clean(p.CITY) === address.city_name &&
    p.STATE === 'CO' &&
    /^\d{5}(\d{4})?$/.test(p.ZIPCODE)
  ) {
    address.postal_code = p.ZIPCODE.slice(0, 5);
    address.plus_four_postal_code = p.ZIPCODE.slice(5) || null;
  }
  await add('normalized_address', 'normalized_address', address, 'parcel', 'account');
  const property = {
    parcel_identifier: id,
    property_legal_description_text: clean(p.LEGAL) || null,
    property_type: 'LandParcel',
  };
  if (clean(p.SUBNAME)) property.subdivision = clean(p.SUBNAME);
  if (a.AcctType === 'Residential') property.property_usage_type = 'Residential';
  if (a.IMPCOUNT === 1 && a.BLTASYEARBUILT > 0) {
    property.property_structure_built_year = a.BLTASYEARBUILT;
    property.build_status = 'Improved';
  }
  await add('property', 'property', property, 'parcel', 'account');
  // A single account-point row gives aggregates. Do not spread them over several structures.
  const single =
    a.OCCCODEDESCRIPTION1 === 'Single Family Residential' && !a.OCCCODE2 && a.IMPCOUNT === 1;
  const inventory = await layer('inventory', 'Imps_CurrentInvntry/FeatureServer/14', 'ACCOUNTNO');
  const [b] = inventory;
  if (
    inventory.length !== 1 ||
    b.ACCOUNTNO !== p.ACCOUNTNO ||
    Number(b.YRBLT) !== a.BLTASYEARBUILT ||
    b.SF !== a.GLA ||
    b.BEDROOMS !== a.BEDROOMCOUNT ||
    b.OCCUPANCY !== a.OCCCODEDESCRIPTION1 ||
    b.BLTASDESC !== a.BLTASDESCRIPTION ||
    b.MULTIBLTASFLAG !== 'NO'
  )
    throw Error('Building inventory mismatch');
  if (
    !single ||
    a.PROPERTYTYPE !== 'Residential' ||
    !Number.isInteger(a.BLTASYEARBUILT) ||
    a.BLTASYEARBUILT < 1000 ||
    !Number.isInteger(a.GLA) ||
    a.GLA <= 0
  )
    throw Error('Expected one assessed single-family dwelling');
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
  };
  structure.number_of_buildings = a.IMPCOUNT;
  if (/^Ranch\b/i.test(a.BLTASDESCRIPTION)) structure.architectural_style_type = 'Ranch';
  if (b.ROOFCOVER === 'Composition Shingle') structure.roof_material_type = 'Composition';
  if (b.INTERIOR === 'Drywall') structure.interior_wall_surface_material_primary = 'Drywall';
  if (b.STORIES > 0) {
    structure.number_of_stories = b.STORIES;
    if (structure.number_of_stories === 1) structure.finished_base_area = a.GLA;
  }
  if (Number.isInteger(a.BasementSF) && Number.isInteger(a.BasementFinRes)) {
    if (a.BasementFinRes < 0 || a.BasementFinRes > a.BasementSF)
      throw Error('Invalid basement areas');
    structure.finished_basement_area = a.BasementFinRes;
    structure.unfinished_basement_area = a.BasementSF - a.BasementFinRes;
  }
  await add('structure', 'structure', structure, 'account', 'inventory');
  function layout(type, index, area, finished) {
    const space = {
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
    Object.assign(space, {
      space_type: type,
      space_type_index: String(index),
      size_square_feet: area,
      is_finished: finished,
      is_exterior: false,
    });
    return space;
  }
  const building = layout('Building', 1, null, true);
  if (Number.isInteger(b.BLDGID) && b.BLDGID > 0) building.building_number = b.BLDGID;
  building.built_year = a.BLTASYEARBUILT;
  building.livable_area_sq_ft = a.GLA;
  await add('layout', 'layout', building, 'account', 'inventory');
  const improvement = {
    improvement_type: 'ResidentialConstruction',
    improvement_action: 'New',
    improvement_status: 'Completed',
    completion_date: null,
    contractor_type: null,
  };
  await add('property_improvement', 'property_improvement', improvement, 'account', 'inventory');
  await link('property_has_property_improvement', 'property', 'property_improvement');
  if (['Forced Air', 'Central Air to Air'].includes(b.HEATTYPE)) {
    const utility = {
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
    // HEATTYPE does not specify the fuel or a separate cooling system.
    utility.heating_system_type = 'Central';
    await add('utility', 'utility', utility, 'inventory');
    await link('property_improvement_has_utility', 'property_improvement', 'utility');
  }
  await add('parcel', 'parcel', { parcel_identifier: id }, 'parcel');
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement');
  for (const key of ['layout', 'structure', 'address'])
    await link(
      'property_improvement_has_' + key,
      'property_improvement',
      key === 'address' ? 'normalized_address' : key,
    );
}
