const root = 'https://maps.bouldercounty.org/arcgis/rest/services/CamaView/';
const parcelFields =
  'OBJECTID,sub,Township,Range,Block,Lot,AccountNo,ParcelNo,LegalDscr,AccountType,StreetNum,PropertyAddress,EstLandSqft,EstLandAcres,Latitude,Longitude,Section_,str_num,str_pfx,str,str_sfx,str_unit,city';
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (x) => clean(x).toUpperCase();
function parcelRecord(rows, id) {
  if (
    rows.length !== 1 ||
    rows[0].ParcelNo !== id ||
    !/^(?!0{12})\d{12}$/.test(id) ||
    !/^[RM]\d{7}$/.test(rows[0].AccountNo)
  )
    throw invalidSourceRecord;
  return rows[0];
}
function rowsOf(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes);
}
function endpoint(view) {
  return root + view + '/MapServer/' + (view.startsWith('PropSearch_') ? '1' : '0') + '/query';
}
function selector(id) {
  return "ParcelNo='" + id + "'";
}
function checkRows(rows, p) {
  for (const row of rows) {
    if (
      row.ParcelNo !== p.ParcelNo ||
      row.AccountNo !== p.AccountNo ||
      upper(row.PropertyAddress) !== upper(p.PropertyAddress) ||
      (row.AccountType && upper(row.AccountType) !== upper(p.AccountType))
    )
      throw invalidSourceRecord;
  }
}

const views = {
  buildings: 'PropSearch_BLDG_ATTRIBUTES',
  areas: 'PropSearch_BLDG_AREA',
  plats: 'PropSearch_PLAT',
};

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  async function link(type, from, to) {
    await writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  }
  async function entity(name, value, ...sources) {
    await writeJson(name, value);
    for (const source of sources)
      await link(
        name.replace(/_\d+$/, '') + '_has_source_http_request',
        name,
        'source_http_request_' + source,
      );
  }

  const requests = new Map(input.captures.captures.map((c) => [c.name, c.request]));
  const id = requests
    .get('parcel')
    ?.multiValueQueryString?.where?.[0]?.match(/^ParcelNo='(\d{12})'$/)?.[1];
  if (
    !id ||
    requests.size !== input.captures.captures.length ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id)
  )
    throw invalidSourceRecord;
  const data = {};
  async function read(name, view, where, fields = '*') {
    const req = requests.get(name);
    if (
      req?.method !== 'GET' ||
      req.url !== endpoint(view) ||
      req.multiValueQueryString?.where?.join() !== where ||
      req.multiValueQueryString?.outFields?.join() !== fields
    )
      throw Error('Mismatched CamaView query: ' + name);
    await writeJson('source_http_request_' + name, req);
    data[name] = JSON.parse(await readCapture(name));
    return rowsOf(data[name]);
  }
  const p = parcelRecord(
    await read('parcel', 'ParcelPropertyView', selector(id), parcelFields),
    id,
  );
  const rows = {};
  for (const [name, view] of Object.entries(views)) {
    rows[name] = await read(name, view, selector(id));
    checkRows(rows[name], p);
  }

  if (Object.keys(data).length !== requests.size) throw Error('Unexpected capture');
  const num = clean(p.StreetNum),
    pre = upper(p.str_pfx),
    street = upper(p.str),
    suffix = upper(p.str_sfx),
    unit = upper(p.str_unit),
    city = upper(p.city);
  const full = [num, pre, street, suffix, unit, city].filter(Boolean).join(' ');
  if (
    !/^[1-9]\d*$/.test(num) ||
    /^(?:NA|UNK|TBA)$/.test(unit) ||
    String(p.str_num) !== num ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9 .'-]+$/.test(street) ||
    (pre && !/^(?:N|S|[NS]?[EW])$/.test(pre)) ||
    (suffix && !/^[A-Z]+$/.test(suffix)) ||
    (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (city && !/^[A-Z .'-]+$/.test(city)) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|NO ADDRESS|UNNAMED|NOT ASSIGNED|VACANT|ADDRESS PENDING|APT|UNIT|SUITE|STE|LOT|SPACE)\b/.test(
      full,
    ) ||
    full !== upper(p.PropertyAddress)
  )
    throw invalidSourceRecord;
  const site = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Boulder',
    street_number: num,
    street_name: street,
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    city_name: city === 'UNINCORPORATED' ? null : city || null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  };
  const location = {
    township: clean(p.Township) || null,
    range: clean(p.Range) || null,
    section: clean(p.Section_) || null,
    block: clean(p.Block) || null,
    lot: clean(p.Lot) || null,
  };
  if (clean(p.Latitude) || clean(p.Longitude)) {
    const latitude = Number(p.Latitude),
      longitude = Number(p.Longitude);
    if (!(latitude > 39 && latitude < 41 && longitude > -106 && longitude < -104))
      throw invalidSourceRecord;
    Object.assign(location, { latitude, longitude });
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(p.LegalDscr) || null,
    subdivision: clean(p.sub) || null,
  };
  const account = upper(p.AccountType);
  if (account === 'RESIDENTIAL CONDO')
    Object.assign(property, { property_type: 'Condominium', ownership_estate_type: 'Condominium' });
  if (account === 'MANUFACTURED HOME') property.property_type = 'ManufacturedHome';
  if (['RESIDENTIAL', 'RESIDENTIAL CONDO', 'MANUFACTURED HOME'].includes(account))
    property.property_usage_type = 'Residential';
  if (['AGRICULTURAL', 'COMMERCIAL', 'INDUSTRIAL'].includes(account))
    property.property_usage_type = account[0] + account.slice(1).toLowerCase();
  if (account === 'VACANT LAND')
    Object.assign(property, { property_type: 'VacantLand', build_status: 'VacantLand' });
  const sources = ['parcel'];

  const { buildings, areas, plats } = rows;
  if (buildings.length) {
    sources.push('buildings');
    const years = new Set(buildings.map((b) => b.YearBuilt));
    if (years.size === 1 && /^(18|19|20)\d\d$/.test(buildings[0].YearBuilt))
      property.property_structure_built_year = buildings[0].YearBuilt;
    if (buildings.every((b) => b.ClassCodeDscr === 'SINGLE FAM RES IMPROVEMENTS'))
      property.property_type = 'SingleFamily';
    if (account === 'MANUFACTURED HOME' && buildings.every((b) => b.DesignDscr === 'SINGLE WIDE'))
      property.structure_form = 'ManufacturedHousingSingleWide';
    if (buildings.some((b) => b.FinishedSqft > 0)) property.build_status = 'Improved';
  }
  if (!property.subdivision && plats.length === 1 && clean(plats[0].SubdivisionName)) {
    property.subdivision = clean(plats[0].SubdivisionName);
    sources.push('plats');
  }

  await entity('property', property, ...sources);
  await entity('normalized_address', site, 'parcel');
  await entity('location', location, 'parcel');
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');

  await entity('parcel', { parcel_identifier: id }, 'parcel');
  await link('property_has_parcel', 'property', 'parcel');
  const rings = data.parcel.features[0].geometry?.rings;
  if (rings?.length === 1) {
    const ring = rings[0];
    if (
      data.parcel.spatialReference?.wkid !== 4326 ||
      ring.length < 4 ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring[ring.length - 1]) ||
      !ring.every(([x, y]) => x > -106 && x < -104 && y > 39 && y < 41)
    )
      throw invalidSourceRecord;
    await entity(
      'geometry',
      { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) },
      'parcel',
    );
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  if (p.EstLandSqft > 0 || p.EstLandAcres > 0) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    };
    if (p.EstLandSqft > 0) lot.lot_area_sqft = p.EstLandSqft;
    if (p.EstLandAcres > 0) lot.lot_size_acre = p.EstLandAcres;
    lot.lot_type = (lot.lot_area_sqft ? lot.lot_area_sqft > 10890 : p.EstLandAcres > 0.25)
      ? 'GreaterThanOneQuarterAcre'
      : 'LessThanOrEqualToOneQuarterAcre';
    await entity('lot', lot, 'parcel');
    await link('property_has_lot', 'property', 'lot');
  }
  for (const [i, row] of plats.entries()) {
    if (!row.PlatReceptionNo) continue;
    const key = 'file_' + (i + 1);
    const date = clean(row.RecordedDt).match(/^\d{4}\/\d\d\/\d\d/)?.[0];
    await entity(
      key,
      {
        name: ['Boulder County plat', row.PlatReceptionNo, clean(row.SubdivisionName), date]
          .filter(Boolean)
          .join(' '),
        original_url:
          endpoint(views.plats) + '?where=ParcelNo%3D%27' + id + '%27&outFields=%2A&f=json',
      },
      'plats',
    );
    await link('property_has_file', 'property', key);
  }
  if (buildings.length) {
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
    const counts = new Set(buildings.map((b) => b.BuildingCount));
    const count = buildings[0].BuildingCount;
    if (
      counts.size !== 1 ||
      !Number.isInteger(count) ||
      count < 1 ||
      count !== new Set(buildings.map((b) => b.BuildingNumber)).size
    )
      throw Error('Conflicting building counts');
    structure.number_of_buildings = count;
    if (buildings.length === 1) {
      const design = upper(buildings[0].DesignDscr);
      if (design === '1 STORY - RANCH') structure.architectural_style_type = 'Ranch';
      const story = design.match(/^(\d+)[ -]STORY\b/);
      if (story) structure.number_of_stories = Number(story[1]);
    }
    const segments = {
      'FIRST FLOOR (ABOVE GROUND) FINISHED AREA': 'finished_base_area',
      'FIRST FLOOR (ABOVE GROUND) UNFINISHED AREA': 'unfinished_base_area',
      '2ND FLOOR AND HIGHER FINISHED AREA': 'finished_upper_story_area',
      '2ND FLOOR AND HIGHER UNFINISHED AREA': 'unfinished_upper_story_area',
      'SUBTERRANEAN BASEMENT FINISHED AREA': 'finished_basement_area',
      'SUBTERRANEAN BASEMENT UNFINISHED AREA': 'unfinished_basement_area',
    };
    let index = 0;
    for (const a of areas) {
      const b = buildings.filter(
        (b) => b.BuildingNumber === a.BuildingNumber && b.SectionNumber === a.SectionNumber,
      );
      if (b.length !== 1 || !Number.isSafeInteger(a.AreaSqft) || a.AreaSqft < 0)
        throw Error('Missing or conflicting building section or area');
      const key = segments[a.AreaDscr];
      if (!key || !a.AreaSqft) continue;
      structure[key] = (structure[key] || 0) + a.AreaSqft;
      // Only a named interior floor or basement with explicit finish can be a layout.
      // An upper-floor aggregate does not identify an individual floor.
      if (key.includes('upper')) continue;
      const layout = {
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
      Object.assign(layout, {
        space_type: key.includes('basement') ? 'Basement' : 'Floor',
        space_type_index: String(++index),
        building_number: a.BuildingNumber,
        is_finished: key.startsWith('finished'),
        is_exterior: false,
        size_square_feet: a.AreaSqft,
      });
      const name = 'layout_' + index;
      await entity(name, layout, 'areas');
      await link('property_has_layout', 'property', name);
    }
    await entity(
      'structure',
      structure,
      'buildings',
      ...(index || Object.keys(segments).some((k) => structure[segments[k]]) ? ['areas'] : []),
    );
    await link('property_has_structure', 'property', 'structure');
    for (let n = 1; n <= index; n++) await link('layout_has_structure', 'layout_' + n, 'structure');
  } else if (areas.length) throw Error('Building areas without buildings');
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
