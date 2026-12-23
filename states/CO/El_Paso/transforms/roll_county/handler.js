function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

// LOCATION is the assessor's physical address. LOCATIONZIP is GIS-derived,
// not a postal assertion. Preserve the card's street and unit identity.
function situs(value) {
  const address = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'El Paso',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: null,
    street_name: null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    street_suffix_type: null,
    unit_identifier: null,
    route_number: null,
  };
  let street = value.trim().toUpperCase().replace(/\s+/g, ' ');
  const unit = street.match(/ (?:#\s*|(?:UNIT|APT|STE|SUITE)\s+#?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/);
  if (unit) {
    address.unit_identifier = unit[1];
    street = street.slice(0, unit.index);
  }
  if (/[#,;/]|\b(?:UNIT|APT|STE|SUITE|BLDG|UNKNOWN|UNASSIGNED|TBD)\b/.test(street))
    return { reason: 'AMBIGUOUS_STREET_OR_UNIT' };
  const parts = street.split(' ');
  if (!/^[1-9]\d*[A-Z]?$/.test(parts[0])) return { reason: 'NO_HOUSE_NUMBER' };
  address.street_number = parts.shift();
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/;
  if (direction.test(parts[0])) address.street_pre_directional_text = parts.shift();
  if (direction.test(parts[parts.length - 1])) address.street_post_directional_text = parts.pop();
  const suffix =
    'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix && parts.length > 1) {
    address.street_suffix_type = suffix;
    parts.pop();
  }
  if (!parts.length || parts.some((s) => direction.test(s)) || !/[A-Z]/.test(parts.join(' ')))
    return { reason: 'INVALID_SITUS_STREET' };
  address.street_name = parts.join(' ');
  return address;
}

function location(legal) {
  return {
    lot: legal?.match(/^LOT\s+([\w-]+)\b/i)?.[1] ?? null,
    block: legal?.match(/\bBL(?:OC)?K\s+([\w-]+)\b/i)?.[1] ?? null,
    township: null,
    range: null,
    section: null,
  };
}

function parcelProperty(row) {
  // The export labels this text as partial. Do not reconstruct extra lines.
  const legal = row.PARTIALLEGAL.trim() || null;
  const property = {
    parcel_identifier: row.PARCEL,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  // Only parse a platted description with an explicit subdivision or filing marker.
  const plat = legal
    ?.replace(/\s+/g, ' ')
    .match(
      /^(?:LOT|TRACT) [\w-]+ (?:BL(?:OC)?K [\w-]+ )?(.+?) (?:SUB(?:DIVISION)?|FIL(?:ING)?)\b/i,
    );
  if (plat) property.subdivision = plat[1];
  if (row.ZONING.trim()) property.zoning = row.ZONING.trim();
  if (row.IMPCOUNT.trim() === '1') {
    if (/^[1-9]\d{3}$/.test(row.YearBlt.trim())) {
      property.property_structure_built_year = Number(row.YearBlt);
      property.build_status = 'Improved';
    }
    if (/^[1-9]\d*$/.test(row.UNITS.trim())) property.number_of_units = Number(row.UNITS);
    if (row.RESSTYLE.trim() === 'MODULAR') property.structure_form = 'Modular';
  }
  if (/^(SINGLE FAMILY RESIDENTIAL|VACANT RESIDENTIAL LOTS)$/.test(row.LANDCODEDESCR.trim()))
    property.property_usage_type = 'Residential';
  return property;
}

function lotSize(acreage) {
  const text = acreage.trim();
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) || !(Number(text) > 0)) return null;
  const sqft = Number(text) * 43560;
  return {
    lot_type: sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    lot_area_sqft: Math.round(sqft),
    lot_size_acre: Number(text),
  };
}

function area(value) {
  const text = String(value ?? '').trim();
  return /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text) ? Number(text.replace(/,/g, '')) : null;
}

function structureFor(b) {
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
  const total = area(b.TotalBSMT);
  const finished = area(b.FinishedBSMT);
  if (finished !== null && (total === null || finished <= total)) {
    structure.finished_basement_area = finished;
    if (total !== null) structure.unfinished_basement_area = total - finished;
  }
  // Above-grade floor area does not establish the finished area.
  // A bi-level's lower story may be below grade.
  const stories = b.RESSTYLE.trim().match(/^(\d+(?:\.5)?) STORY$/i);
  if (stories) structure.number_of_stories = Number(stories[1]);
  return structure;
}

function spaces(b, structure) {
  const layouts = [];
  function add(type, index, size, finished) {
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
      space_type_index: String(index),
      size_square_feet: size,
      is_exterior: false,
      is_finished: finished,
    });
  }
  // Room counts cannot supply the finish flag required by layout.
  // Only a wholly finished or wholly unfinished basement has a known flag.
  const basement = area(b.TotalBSMT);
  if (basement > 0 && [0, basement].includes(structure.finished_basement_area))
    add('Basement', 1, basement, basement === structure.finished_basement_area);
  // The roll does not report garage finish, which layout requires.
  return layouts;
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const captures = input.captures.captures;
  const roll = captures.find((c) => c.name === 'roll');
  const request = roll?.request;
  const date = request?.url?.match(/^https:\/\/epc-assets\.elpasoco\.com\/wp-content\/uploads\/sites\/4\/Data\/EPC-Parcel-Data-(\d{8})\.zip$/)?.[1];
  if (captures.length !== 1 || request?.method !== 'GET' || !date ||
      roll.provenance?.member !== 'EPC Parcel Data.txt' || roll.provenance.source_id !== 'epc_roll')
    return reject('INVALID_ROLL_SOURCE');
  const row = parseJson(await readCapture('roll'));
  const id = row?.PARCEL;
  const fields = ['LastUpdate', 'LOCATION', 'PARTIALLEGAL', 'ZONING', 'LANDCODEDESCR', 'Acreage',
    'IMPCOUNT', 'IMPLOCALDESCR', 'YearBlt', 'UNITS', 'RESSTYLE', 'TotalBSMT', 'FinishedBSMT',
    'MARKETVALUE', 'ASSESSEDVALUE_NONSCHOOL'];
  if (typeof id !== 'string' || !/^\d{10}$/.test(id) || input.parcel?.parcel_identifier !== id ||
      input.captures.request_identifier !== id || !fields.every((k) => typeof row[k] === 'string'))
    return reject('INVALID_ROLL_ROW');
  const stamp = row.LastUpdate.match(/^(\d\d?)\/(\d\d?)\/(\d{4})$/);
  if (!stamp || stamp[3] + stamp[1].padStart(2, '0') + stamp[2].padStart(2, '0') !== date)
    return reject('INCONSISTENT_ROLL_DATE');
  const site = situs(row.LOCATION);
  if (site.reason) return reject(site.reason);
  const property = parcelProperty(row);
  await writeJson('source_http_request', request);
  await writeJson('property', property);
  await writeJson('parcel', { parcel_identifier: id });
  await writeRelationship({
    type: 'property_has_parcel',
    name: 'rel_parcel',
    from: 'property',
    to: 'parcel',
  });
  for (const from of ['parcel', 'property']) {
    await writeRelationship({
      type: from + '_has_source_http_request',
      name: 'rel_source_' + from,
      from,
      to: 'source_http_request',
    });
  }
  async function attach(type, name, data, from = 'property') {
    await writeJson(name, data);
    await writeRelationship({
      type: from + '_has_' + type,
      name: 'rel_' + name,
      from,
      to: name,
    });
    await writeRelationship({
      type: type + '_has_source_http_request',
      name: 'rel_source_' + name,
      from: name,
      to: 'source_http_request',
    });
  }
  const lot = lotSize(row.Acreage);
  if (lot) await attach('lot', 'lot', lot);
  if (row.IMPCOUNT.trim() === '1' && row.IMPLOCALDESCR.trim() === 'SINGLE FAMILY RESIDENTIAL') {
    const structure = structureFor(row);
    await attach('structure', 'structure', structure);
    const layouts = spaces(row, structure);
    for (const [index, layout] of layouts.entries()) {
      const name = 'layout_' + (index + 1);
      await attach('layout', name, layout);
      await writeRelationship({
        type: 'layout_has_structure',
        name: 'rel_' + name + '_structure',
        from: name,
        to: 'structure',
      });
    }
  }
  await writeJson('normalized_address', site);
  await writeJson('location', location(property.property_legal_description_text));
  for (const [key, to] of [
    ['address', 'normalized_address'],
    ['location', 'location'],
  ]) {
    await writeRelationship({
      type: 'property_has_' + key,
      name: 'rel_' + key,
      from: 'property',
      to,
    });
    await writeRelationship({
      type: to + '_has_source_http_request',
      name: 'rel_source_' + key,
      from: to,
      to: 'source_http_request',
    });
  }
}
