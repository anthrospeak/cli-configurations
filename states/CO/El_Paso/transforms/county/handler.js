function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function situs(card) {
  // The assessor's "adr" field can be a mailing address. Use the situs header only.
  const header = card.parcel.header.header_address;
  if (header != null && typeof header !== 'string' && !Array.isArray(header))
    return { reason: 'INVALID_SITUS_ADDRESS' };
  const addresses = Array.isArray(header)
    ? header
    : header?.trim().startsWith('[')
      ? parseJson(header)
      : [header || ''];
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
  const details = card.parcel.sections[0][0];
  if (!Array.isArray(details) || details.length !== 1 || details[0]?.id !== card.id || card.active !== true)
    return { reason: 'AMBIGUOUS_SCHEDULE' };
  const clean = (v) => v.trim().toUpperCase().replace(/\s+/g, ' ');
  if (!Array.isArray(addresses) || addresses.length !== 1 || typeof addresses[0] !== 'string')
    return { reason: 'INVALID_SITUS_ADDRESS' };
  let street = clean(addresses[0]);
  const listed = details[0].address_list;
  if (listed != null) {
    const sites = Array.isArray(listed) ? listed : parseJson(listed);
    if (!Array.isArray(sites) || sites.length !== 1 || typeof sites[0] !== 'string' || clean(sites[0]) !== street)
      return { reason: 'CONFLICTING_SITUS_ADDRESS' };
  }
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

function location(card, legal) {
  const location = {
    lot: legal?.match(/^LOT\s+([\w-]+)\b/i)?.[1] ?? null,
    block: legal?.match(/\bBL(?:OC)?K\s+([\w-]+)\b/i)?.[1] ?? null,
    township: null,
    range: null,
    section: null,
  };
  // Use the assessor center only when both coordinates agree with the parcel
  // extent. An extent midpoint need not lie within a parcel.
  const points = Array.from((card.parcel.bounds || '').matchAll(/(-\d+\.\d+)\s+(\d+\.\d+)/g));
  if (points.length) {
    const extent = (i) => {
      const values = points.map((p) => Number(p[i]));
      return [Math.min(...values), Math.max(...values)];
    };
    const [west, east] = extent(1);
    const [south, north] = extent(2);
    const x = Number(card.ctx);
    const y = Number(card.cty);
    const inside = x >= west && x <= east && y >= south && y <= north;
    if (inside) {
      location.longitude = x;
      location.latitude = y;
    }
  }
  return location;
}

function parcelProperty(card) {
  const {
    id,
    parcel: { sections },
  } = card;
  const details = sections[0][0][0];
  const legal = details.legalText?.trim() || null;
  const property = {
    parcel_identifier: id,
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
  if (details.zone?.trim()) property.zoning = details.zone.trim();
  const buildings = sections[2]?.[0] ?? [];
  if (!Array.isArray(buildings) || buildings.some((b) => b.id != null && b.id !== id)) return { reason: 'BUILDING_SCHEDULE_MISMATCH' };
  if (buildings.length === 1) {
    const { YearBlt, UnitCount, ResStyle } = buildings[0];
    if (Number.isInteger(YearBlt) && YearBlt >= 1000) {
      property.property_structure_built_year = YearBlt;
      property.build_status = 'Improved';
    }
    if (Number.isInteger(UnitCount) && UnitCount > 0) property.number_of_units = UnitCount;
    if (ResStyle === 'MODULAR') property.structure_form = 'Modular';
  }
  const uses = sections[1]?.[0] ?? [];
  if (!Array.isArray(uses) || uses.some((u) => u.id != null && u.id !== id)) return { reason: 'LAND_SCHEDULE_MISMATCH' };
  if (
    uses.length &&
    uses.every((u) =>
      /^(SINGLE FAMILY RESIDENTIAL|VACANT RESIDENTIAL LOTS)$/.test(u.CountyUseDescription),
    )
  )
    property.property_usage_type = 'Residential';
  return property;
}

// A simple exterior ring is lossless in geometry.polygon. Never flatten holes
// or join disjoint polygons into a fabricated boundary.
function boundary(wkt) {
  const ring = wkt?.match(/^MULTIPOLYGON\s*\(\s*\(\s*\(([^()]+)\)\s*\)\s*\)$/i);
  if (!ring) return null;
  const polygon = [];
  for (const point of ring[1].split(',')) {
    const pair = point.trim().split(/\s+/).map(Number);
    if (pair.length !== 2 || !pair.every(Number.isFinite)) return null;
    const [longitude, latitude] = pair;
    if (Math.abs(longitude) > 180 || Math.abs(latitude) > 90) return null;
    polygon.push({ longitude, latitude });
  }
  const end = polygon[polygon.length - 1];
  if (
    polygon.length < 4 ||
    polygon[0].latitude !== end.latitude ||
    polygon[0].longitude !== end.longitude
  )
    return null;
  return { polygon };
}

function lotSize(uses) {
  // A single land use describes the parcel. Do not sum overlapping classifications.
  if (uses?.length !== 1 || uses[0].Category !== 'L') return null;
  const area = uses[0].DisplayArea?.trim().match(/^([\d,]+(?:\.\d+)?)\s*(SQFT|ACRES?)$/i);
  if (!area) return null;
  const value = Number(area[1].replace(/,/g, ''));
  if (!(value > 0)) return null;
  const sqft = area[2].toUpperCase() === 'SQFT' ? value : value * 43560;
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
    lot_size_acre: sqft / 43560,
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
  const stories = b.ResStyle?.match(/^(\d+(?:\.5)?) STORY$/i);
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
  // The card does not report garage finish, which layout requires.
  return layouts;
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const captures = input.captures.captures;
  const request = captures.find((c) => c.name === 'card')?.request;
  if (captures.length !== 1 || request?.method !== 'GET')
    throw Error('Expected assessor card request');
  const card = parseJson(await readCapture('card'));
  const id = card?.id;
  if (
    typeof id !== 'string' || !/^\d{10}$/.test(id) ||
    card.parcel?.header?.par !== id || !Array.isArray(card.parcel.sections?.[0]) ||
    request.url !== 'https://property.spatialest.com/co/elpaso/api/v1/recordcard/' + id ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id) ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    return reject('INVALID_ASSESSOR_CARD');
  if (card.active !== true) return reject('INACTIVE_PARCEL');
  const site = situs(card);
  if (site.reason) return reject(site.reason);
  const property = parcelProperty(card);
  if (property.reason) return reject(property.reason);
  const sections = card.parcel.sections;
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
  const geometry = boundary(card.parcel.bounds);
  if (geometry) await attach('geometry', 'geometry', geometry, 'parcel');
  const lot = lotSize(sections[1]?.[0]);
  if (lot) await attach('lot', 'lot', lot);
  const buildings = sections[2]?.[0] ?? [];
  if (buildings.length === 1 && buildings[0].CountyUseDescription === 'SINGLE FAMILY RESIDENTIAL') {
    const structure = structureFor(buildings[0]);
    await attach('structure', 'structure', structure);
    const layouts = spaces(buildings[0], structure);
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
  await writeJson('location', location(card, property.property_legal_description_text));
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
