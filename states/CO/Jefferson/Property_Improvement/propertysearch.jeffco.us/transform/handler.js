const assessor = 'https://propertysearch.jeffco.us/api/';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(street, cityZip, county = 'Jefferson') {
  const locality = /^([A-Z .'-]+),? ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
    clean(cityZip).toUpperCase(),
  );
  const tokens = clean(street).toUpperCase().replace(/\./g, '').split(' ');
  const number = tokens.shift();
  check(locality && /^\d+[A-Z]?$/.test(number) && +number !== 0, 'Invalid property address');
  const dir = /^(N|NE|E|SE|S|SW|W|NW)$/;
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const unitAt = tokens.findIndex((t) => /^(?:UNIT|APT|STE|SUITE|#.*)$/.test(t));
  const unit =
    unitAt < 0
      ? null
      : tokens
          .splice(unitAt)
          .join(' ')
          .replace(/^(?:(?:UNIT|APT|STE|SUITE) )?#?\s*/, '');
  const post = tokens.length > 1 && dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'St Dr Ave Pl Blvd Pkwy Rd Cir Sq Ct Way Trl Ln Ter Hwy Loop Run Aly Pt Path Pass Pike Vw Cv Rdg Xing Grv Bnd Hts Gln Park'.split(
      ' ',
    );
  const suffix = tokens.length > 1 && suffixes.find((s) => s.toUpperCase() === tokens.at(-1));
  if (suffix) tokens.pop();
  check(
    tokens.length &&
      (unitAt < 0 || /^[A-Z\d-]+$/.test(unit)) &&
      !tokens.some((t) => dir.test(t)) &&
      !tokens.slice(0, -1).some((t) => suffixes.some((s) => s.toUpperCase() === t)),
    'Ambiguous street or unit',
  );
  return {
    country_code: 'US',
    state_code: locality[2],
    county_name: county,
    city_name: locality[1],
    postal_code: locality[3],
    plus_four_postal_code: locality[4] || null,
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
  };
}

// The seed's GIS PIN is called AIN by the assessor. The latter's numeric PIN
// and opaque public property key must agree on all subsequent requests.
async function collect(id, read) {
  check(
    typeof id === 'string' && /^\d{2}-\d{3}-\d{2}-\d{3}$/.test(id),
    'Expected a Jefferson parcel ID string',
  );
  const lookup = await read('index', assessor + 'ain', { ain: [id] });
  const row = lookup.items?.[0];
  check(
    lookup.totalCount === 1 &&
      lookup.items.length === 1 &&
      row.ain === id &&
      /^\d+$/.test(row.pin) &&
      /^[\w-]+$/.test(row.uniquePropertyId),
    'Ambiguous or missing assessor match',
  );
  const { pin, uniquePropertyId: key } = row;
  async function api(name, path, root = assessor) {
    const data = await read(name, root + path);
    check(data.success === true && data.responseStatus === 200, 'Invalid response for ' + name);
    return data;
  }
  function verify(p) {
    check(
      p?.ain === id &&
        p.pin === pin &&
        p.uniquePropertyId === key &&
        clean(p.propertyAddress) === clean(row.propertyAddress) &&
        clean(p.propertyCityStateZip) === clean(row.city) + ', CO ' + row.postalCode,
      'Parcel or situs conflict',
    );
    return p;
  }
  const card = verify((await api('card', 'property/' + key)).propertyDetails);
  const address = site(card.propertyAddress, card.propertyCityStateZip);
  async function list(name, type = name, param = key) {
    const rows = (await api(name, type + '/' + param))[type + 'DetailsList'];
    check(Array.isArray(rows) && rows.every((x) => x.pin === pin), 'Detail PIN mismatch for ' + name);
    return rows;
  }
  const legal = await list('legal', 'legalDescription');
  check(legal.length > 0, 'No legal description');
  const result = { id, card, address, legal };
  result.buildings = await list('buildings', 'inventoryImprovement');
  result.extras = await list('extras', 'inventoryExtraFeature');
  for (const [i, b] of result.buildings.entries()) {
    check(Number.isInteger(b.inventoryImprovementId), 'Missing inventory ID');
    for (const type of ['SubArea', 'StructuralUnit', 'StructuralArea']) {
      const items = await list(type.toLowerCase() + i, 'improvement' + type, b.inventoryImprovementId);
      check(
        items.every((x) => x.improvementNumber === b.improvementNumber),
        'Conflicting improvement numbers',
      );
      b[type] = items;
    }
  }
  return result;
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const capture = (name) => input.captures.captures.find((c) => c.name === name);
  const id = capture('index')?.request.multiValueQueryString?.ain?.[0];
  check(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (v) => v == null || v === id,
    ),
    'Wrong requested parcel',
  );
  const data = await collect(id, async (name, url) => {
    const req = capture(name)?.request;
    check(req?.url === url && req.method === 'GET', 'Unexpected source for ' + name);
    return JSON.parse(await readCapture(name));
  });
  const { address, card, legal } = data;
  let serial = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  const source = (k) => 'source_http_request_' + k.replace(/-/g, '_').toLowerCase();
  for (const { name, request } of input.captures.captures) {
    await writeJson(source(name), request);
    await link('source_http_request_has_source_document', source(name), input.capture_documents[name]);
  }
  async function emit(type, name, value, ...sources) {
    await writeJson(name, value);
    for (const k of new Set(sources)) await link(type + '_has_source_http_request', name, source(k));
    return name;
  }
  await emit('normalized_address', 'normalized_address', address, 'index', 'card');
  const subdivision = clean(card.subdivision).replace(/^\d+\s+/, '') || undefined;
  const description = legal
    .map((r) =>
      [
        ['Lot', r.lot],
        ['Block', r.block],
        ['Tract', r.tract],
        ['Section', r.section],
        ['Township', r.township],
        ['Range', r.range],
        ['Quarter', r.quarterSection],
      ]
        .filter(([, v]) => clean(v))
        .map((pair) => pair.join(' '))
        .join(', '),
    )
    .filter(Boolean)
    .join(' / ');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: [subdivision, description].filter(Boolean).join(', ') || null,
    subdivision,
  };
  if (/\bResidential\b/i.test(card.propertyClassDescription))
    property.property_usage_type = 'Residential';
  const propertySources = ['card', 'legal'];
  if (data.buildings?.length) {
    property.build_status = 'Improved';
    const b = data.buildings[0];
    if (data.buildings.length === 1) {
      if (b.yearBuilt > 1600) property.property_structure_built_year = b.yearBuilt;
      const units = b.StructuralUnit.find(
        (r) => r.structuralUnitDescription === 'Nbr of Dwelling Units',
      )?.units;
      if (Number.isInteger(units) && units > 0) {
        property.number_of_units = units;
        propertySources.push('structuralunit0');
      }
    }
    propertySources.push('buildings');
  }
  await emit('property', 'property', property, ...propertySources);
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'index', 'card');
  // The inventory is construction evidence, not a permit register. Neither
  // adjusted age nor a remodel year is an original construction year.
  const indexes = new Map();
  let layoutCount = 0;
  async function layout(space_type, size_square_feet, is_finished, is_exterior, year, ...sources) {
    const position = (indexes.get(space_type) || 0) + 1;
    indexes.set(space_type, position);
    const value = {
      ...{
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
      },
      space_type,
      space_type_index: String(position),
      size_square_feet,
      is_finished,
      is_exterior,
    };
    if (Number.isInteger(year) && year >= 1600) value.built_year = year;
    const key = await emit('layout', 'layout_' + ++layoutCount, value, ...sources);

    return key;
  }
  // The schema permits only one primary structure. Unsupported multi-building
  // records must not silently attach another structure's rooms or equipment.
  check(data.buildings.length === 1, 'Expected one inventoried building');
  const b = data.buildings[0];
  check(
    b.yearBuilt > 1600 && b.grossArea > 0 && b.percentComplete === 100,
    'Need dated, complete construction',
  );
  const house = await layout('Building', b.grossArea, true, false, b.yearBuilt, 'buildings');
  const structure = {
    ...{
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
    },
    number_of_buildings: 1,
  };
  if (/1 Story\/Ranch$/i.test(b.designDescription)) {
    structure.architectural_style_type = 'Ranch';
    structure.number_of_stories = 1;
  }
  if (b.constructionClass === 'Brick') structure.exterior_wall_material_primary = 'Brick';
  const basement = b.SubArea.find((r) => r.subAreaDescription === 'Basement Total')?.area;
  const finish = b.StructuralArea.filter((r) => /^Bsmt Finish\b/.test(r.structuralAreaDescription));
  if (basement && finish.length === 1 && finish[0].area <= basement) {
    structure.finished_basement_area = finish[0].area;
    structure.unfinished_basement_area = basement - finish[0].area;
  }
  const base = b.SubArea.find((r) => r.subAreaDescription === 'First Floor')?.area;
  if (base && basement)
    structure.foundation_type =
      base === basement ? 'Full Basement' : basement < base ? 'Partial Basement' : null;
  await emit('structure', 'structure', structure, 'buildings', 'subarea0', 'structuralarea0');
  const utility = {
    ...{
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
    },
  };
  const hvac = b.StructuralArea.map((x) => x.structuralAreaDescription);
  if (hvac.some((x) => /^Central Air\b/.test(x))) utility.cooling_system_type = 'CentralAir';
  if (b.StructuralUnit.some((x) => x.structuralUnitDescription === 'Solar Electric' && x.units > 0))
    utility.solar_panel_present = true;
  const hasUtility = utility.cooling_system_type || utility.solar_panel_present;
  if (hasUtility) await emit('utility', 'utility', utility, 'structuralarea0', 'structuralunit0');
  const residential = /Single Family|Residential/i.test(b.propertyTypeDescription);
  const kind = residential ? 'ResidentialConstruction' : 'GeneralBuilding';
  async function improvement(key, improvement_type, improvement_action, source) {
    const value = {
      ...{
        improvement_type: null,
        improvement_status: null,
        completion_date: null,
        contractor_type: null,
      },
      improvement_type,
      improvement_action,
      improvement_status: 'Completed',
    };
    const name = await emit('property_improvement', 'property_improvement_' + key, value, source);
    await link('property_has_property_improvement', 'property', name);
    return name;
  }
  // Only the principal construction can carry direct address and layout links.
  const primary = await improvement('building', kind, 'New', 'buildings');
  await link('parcel_has_property_improvement', 'parcel', primary);
  await link('property_improvement_has_address', primary, 'normalized_address');
  await link('property_improvement_has_structure', primary, 'structure');
  await link('property_improvement_has_layout', primary, house);
  if (hasUtility) await link('property_improvement_has_utility', primary, 'utility');
  if (b.remodelYear > 0) await improvement('remodel', kind, 'Alteration', 'buildings');
  for (const [i, x] of data.extras.entries()) {
    if (x.yearBuilt > 0 && x.sqFtUnits > 0 && /^(?:Carport|Shed|Garage|Barn)\b/i.test(x.description))
      await improvement('extra_' + i, 'GeneralBuilding', 'New', 'extras');
  }
}
