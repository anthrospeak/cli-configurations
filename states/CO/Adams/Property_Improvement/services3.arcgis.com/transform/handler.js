const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
function street(v) {
  const words = {
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
    PARKWAY: 'PKWY',
    STREET: 'ST',
    PLACE: 'PL',
    ROAD: 'RD',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    COURT: 'CT',
    LANE: 'LN',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  };
  return upper(v)
    .replace(/\./g, '')
    .split(' ')
    .map((s) => words[s] || s)
    .join(' ');
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const requests = new Map();
  for (const { name, request } of input.captures.captures) {
    if (requests.has(name)) throw Error('Repeated capture');
    requests.set(name, request);
    await writeJson('source_http_request_' + name.replace(/-/g, '_'), request);
  }
  async function link(type, from, to) {
    await writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  }
  async function entity(name, data, ...sources) {
    await writeJson(name, data);
    const kind = name.replace(/_\d+$/, '');
    for (const key of sources) {
      if (!requests.has(key)) throw Error('Missing ' + key);
      await link(
        kind + '_has_source_http_request',
        name,
        'source_http_request_' + key.replace(/-/g, '_'),
      );
    }
  }
  const id = requests
    .get('parcels')
    ?.multiValueQueryString?.where?.[0]?.match(/^PARCELNB='([A-Z0-9]{13})'$/)?.[1];
  if (
    !id ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    (input.parcel_id != null && input.parcel_id !== id)
  )
    throw Error('Parcel mismatch');
  async function gis(layer) {
    const key = layer.toLowerCase().replace(/_/g, '-');
    const req = requests.get(key);
    const field = layer === 'Building_Permits_Eye_On_Adams' ? 'Parcel_' : 'PARCELNB';
    if (
      req?.url !==
        'https://services3.arcgis.com/4PNQOtAivErR7nbT/ArcGIS/rest/services/' +
          layer +
          '/FeatureServer/0/query' ||
      req.multiValueQueryString.where.join() !== field + "='" + id + "'"
    )
      throw Error('Mismatched GIS request');
    const data = JSON.parse(await readCapture(key));
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
      throw Error('Incomplete ' + layer);
    return data.features.map(({ attributes: a, geometry }) => {
      if (
        (a[field] ?? a.parcelnb) !== id ||
        ((a.PIN ?? a.pin) != null && (a.PIN ?? a.pin) !== id.slice(1))
      )
        throw Error('Conflicting parcel number');
      return { ...a, geometry };
    });
  }
  const parcels = await gis('Parcels'),
    points = await gis('Addresses');
  if (parcels.length !== 1 || points.length !== 1) throw Error('Ambiguous parcel or situs');
  const [p] = parcels,
    [point] = points;
  const account = point.Acct_Nb;
  const line = clean(
    [p.STREETNO, p.STREETDIR, p.STREETNAME, p.STREETSUF, p.STREETPOSTDIR].join(' '),
  );
  if (
    [
      ['St_Num', 'STREETNO'],
      ['St_Dir', 'STREETDIR'],
      ['St_Name', 'STREETNAME'],
      ['St_Type', 'STREETSUF'],
    ].some(([a, b]) => upper(point[a]) !== upper(p[b]))
  )
    throw Error('Situs components disagree');
  if (
    !account ||
    !clean(p.STREETNO) ||
    !clean(p.STREETNAME) ||
    clean(p.STREETALP) ||
    clean(point.Unit) ||
    clean(point.MH_Space) ||
    street(line) !== street(p.CONCATADDR1) ||
    street(line) !== street(point.ADDR_FULL)
  )
    throw Error('Incomplete or conflicting unit or street');
  const site = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Adams',
    city_name: upper(p.LOCCITY) || null,
    postal_code: clean(p.LOCZIP) || null,
    plus_four_postal_code: null,
    street_number: clean(p.STREETNO),
    street_name: upper(p.STREETNAME),
    street_pre_directional_text: upper(p.STREETDIR) || null,
    street_post_directional_text: upper(p.STREETPOSTDIR) || null,
    street_suffix_type:
      clean(p.STREETSUF)
        .toLowerCase()
        .replace(/^./, (x) => x.toUpperCase()) || null,
    unit_identifier: null,
    route_number: null,
  };
  await entity('normalized_address', site, 'parcels', 'addresses');

  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(p.LEGAL) || null,
    subdivision: clean(p.SUBNAME) || null,
  };
  if (input.captures.request_identifier != null && input.captures.request_identifier !== id)
    throw Error('Request identifier mismatch');

  const buildings = await gis('Property_Improvements');
  if (buildings.some((b) => b.accountno !== account)) throw Error('Improvement account mismatch');
  const residential = buildings.filter((b) => b.proptype === 'Residential');
  if (residential.length === 1) {
    property.property_usage_type = 'Residential';
    property.build_status = 'Improved';
    if (residential[0].yrblt >= 1000) property.property_structure_built_year = residential[0].yrblt;
  }
  function structure(b) {
    const value = {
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
    const stories = b.bltasdesc?.match(/^(?:Ranch )?(\d+(?:\.5)?) Story$/i);
    if (stories) value.number_of_stories = Number(stories[1]);
    if (/^Ranch\b/i.test(b.bltasdesc)) value.architectural_style_type = 'Ranch';
    // Frame Siding does not identify the cladding or frame material.
    if (b.finbsmntsf != null && b.bsmntsf >= b.finbsmntsf) {
      value.finished_basement_area = b.finbsmntsf;
      value.unfinished_basement_area = b.bsmntsf - b.finbsmntsf;
    }
    return value;
  }
  function layout(b, space_type, idx, size_square_feet = null, is_finished = true) {
    const entry = {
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
      space_type,
      space_type_index: String(idx),
      size_square_feet,
      is_finished,
      is_exterior: false,
    };
    if (Number.isInteger(Number(b.bldgid))) entry.building_number = Number(b.bldgid);
    if (b.yrblt >= 1000 && ['Living Area', 'Building'].includes(space_type))
      entry.built_year = b.yrblt;
    return entry;
  }

  const permits = await gis('Building_Permits_Eye_On_Adams');
  await entity(
    'property',
    property,
    'parcels',
    'property-improvements',
    'building-permits-eye-on-adams',
  );
  await entity('parcel', { parcel_identifier: id }, 'parcels');
  let count = 0;
  async function improvement(value, source) {
    const key = 'property_improvement_' + ++count;
    await entity(key, { completion_date: null, contractor_type: null, ...value }, source);
    await link('property_has_property_improvement', 'property', key);
    if (count === 1) {
      await link('parcel_has_property_improvement', 'parcel', key);
      await link('property_improvement_has_address', key, 'normalized_address');
    }
    return key;
  }
  // Preserve all site-matched county permit records, if present.
  for (const r of permits) {
    if (!r.RecordID_ || street(r.CombinedAddress) !== street(line))
      throw Error('Conflicting permit situs');
    const desc = upper([r.TypeOfWork, r.Description].join(' '));
    const type = /ROOF/.test(desc)
      ? 'Roofing'
      : /SOLAR/.test(desc)
        ? 'Solar'
        : /FENCE/.test(desc)
          ? 'Fencing'
          : 'GeneralBuilding';
    const status =
      { 'Permit Issued': 'Permitted', Completed: 'Completed', Cancelled: 'Cancelled' }[
        r.ApplicationStatus
      ] ?? null;
    const action = ['New', 'Replacement', 'Repair', 'Alteration', 'Addition', 'Remove'].includes(
      r.ClassOfWork,
    )
      ? r.ClassOfWork
      : null;
    await improvement(
      {
        permit_number: r.RecordID_,
        improvement_type: type,
        improvement_action: action,
        improvement_status: status,
      },
      'building-permits-eye-on-adams',
    );
  }
  // An assessor building is evidence of construction, not a permit.
  // A year alone cannot supply an exact completion date.
  if (!count) {
    if (buildings.length !== 1 || !(buildings[0].yrblt >= 1000 && buildings[0].sf > 0))
      throw Error('Need a single documented building for construction fallback');
    const b = buildings[0];
    const name = await improvement(
      {
        improvement_type:
          b.proptype === 'Residential' ? 'ResidentialConstruction' : 'GeneralBuilding',
        improvement_action: 'New',
        improvement_status: 'Completed',
      },
      'property-improvements',
    );
    await entity('structure', structure(b), 'property-improvements');
    await link('property_improvement_has_structure', name, 'structure');
    await entity(
      'layout',
      layout(b, b.proptype === 'Residential' ? 'Living Area' : 'Building', 1, b.sf),
      'property-improvements',
    );
    await link('property_improvement_has_layout', name, 'layout');
  }
}
