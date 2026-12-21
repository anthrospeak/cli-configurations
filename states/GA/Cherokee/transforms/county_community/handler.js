function situs(street, city = null, zip = null) {
  if (
    typeof street !== 'string' ||
    /\b(?:UNKNOWN|UNASSIGNED|UNADDRESSED|UNAVAILABLE|TBD|VACANT|NONE|NULL|N A|NO ADDRESS|NOT ASSIGNED|UNNAMED|UNDETERMINED|MULTIPLE|VARIOUS|UNK)\b/i.test(
      street,
    )
  )
    throw invalidSourceRecord;
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9-]+))?$/.exec(
    street.toUpperCase().trim().replace(/\s+/g, ' '),
  );
  if (!m || !/[A-Z]/.test(m[2]) || /\b(?:APT|UNIT|SUITE|STE|PO BOX|BOX|LOT)\b| \d+$/.test(m[2]))
    throw invalidSourceRecord;
  const parts = m[2].replace(/\./g, '').split(' ');
  const dir = /^(N|S|E|W|NE|SE|NW|SW)$/;
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null;
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null;
  const suffixes = {
    WK: 'Walk',
    TR: 'Trl',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    CREEK: 'Crk',
    LANE: 'Ln',
    CIRCLE: 'Cir',
    COURT: 'Ct',
    AVENUE: 'Ave',
    BOULEVARD: 'Blvd',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    HIGHWAY: 'Hwy',
    WALK: 'Walk',
    PLACE: 'Pl',
  };
  for (const x of 'Crk Rd St Dr Ln Cir Way Ave Blvd Ct Pkwy Trl Hwy Walk Pl Pass Run Pt Sq Ter Cv Trce Loop Bnd Grv Path Vw Rdg'.split(
    ' ',
  ))
    suffixes[x.toUpperCase()] = x;
  const suffix = parts.length > 1 ? suffixes[parts.at(-1)] || null : null;
  if (suffix) parts.pop();
  if (!/[A-Z]/.test(parts.join(' '))) throw Error('Missing street name');
  if (
    city !== null &&
    (!/^[A-Z][A-Z '-]+$/i.test(city) || /^(?:UNKNOWN|NONE|TBD|NULL|UNASSIGNED|NA)$/i.test(city))
  )
    throw Error('Invalid situs city');
  if (zip !== null && !/^3\d{4}(-\d{4})?$/.test(zip)) throw Error('Invalid situs ZIP');
  return {
    country_code: 'US',
    county_name: 'Cherokee',
    state_code: 'GA',
    city_name: city?.toUpperCase() ?? null,
    postal_code: zip?.slice(0, 5) ?? null,
    plus_four_postal_code: zip?.slice(6) || null,
    street_number: m[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
  };
}

// The Community "My Property" search labels REALKEY as Property ID.
const endpoint = 'https://community.spatialest.com/ga/cherokee/data/ajaxcalls/db/getData.php';
const form = (id) => 'qtype=assessment_info&field=prc_search%3Aid&value=' + id;
function record(rows, id) {
  if (!Array.isArray(rows) || rows.length !== 1) throw invalidSourceRecord;
  const d = rows[0];
  if (
    d.REALKEY !== id ||
    d.property_i !== id ||
    typeof d.PARCEL_NO !== 'string' ||
    !/^\d{2}[A-Z]\d{2}[A-Z]?\d{3}[A-Z]?$/.test(d.PARCEL_NO)
  )
    throw invalidSourceRecord;
  if (
    !Array.isArray(d.imprv) ||
    !Array.isArray(d.saleshistory) ||
    d.imprv.some((b) => b.REALKEY !== id) ||
    d.saleshistory.some((s) => s.id !== id)
  )
    throw invalidSourceRecord;
  return { d, address: situs(d.FullAddress) };
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [c, ...others] = input.captures.captures;
  if (others.length || c?.name !== 'property' || c.request.url !== endpoint)
    throw Error('Unexpected capture');
  const req = 'source_http_request_property';
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to });
  await writeJson(req, c.request);
  const doc = input.capture_documents?.property;
  if (doc) await link('source_http_request_has_source_document', req, doc);
  async function entity(type, data, suffix = '') {
    const name = type + suffix;
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, req);
    return name;
  }

  const id = /&value=([1-9]\d{0,8})$/.exec(c.request.body)?.[1];
  if (!id || c.request.method !== 'POST' || c.request.body !== form(id))
    throw invalidSourceRecord;
  const { d, address } = record(JSON.parse(readCaptureBytes(c.name).toString()), id);
  const parcel_identifier = d.PARCEL_NO;
  const legal = d.legal_description?.trim() || null;
  const property = {
    parcel_identifier,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  const lotMatch =
    /\b(?:LOT|LT)\s+([A-Z0-9-]+)[, ]+([A-Z][A-Z '.-]*?)(?=\s+(?:PH|PHASE|UNIT|SEC|BLK)\b|$)/i.exec(
      legal,
    );
  if (lotMatch) property.subdivision = lotMatch[2].trim();
  if (d.imprv.length) {
    property.build_status = 'Improved';
    if (d.imprv.every((b) => b.DIGCLASS === 'R')) property.property_usage_type = 'Residential';
    if (d.imprv.length === 1 && /^(?:1[6789]|20)\d\d$/.test(d.imprv[0].year_built))
      property.property_structure_built_year = Number(d.imprv[0].year_built);
  }
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', address));
  const location = {
    township: null,
    range: null,
    section: null,
    block: /\b(?:BLOCK|BLK) ([A-Z0-9]+)\b/i.exec(legal)?.[1] || null,
    lot: /\b(?:LOT|LT)\s+([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null,
  };
  if (d.lat || d.lng) {
    const latitude = Number(d.lat),
      longitude = Number(d.lng);
    if (!(latitude > 33 && latitude < 35 && longitude > -86 && longitude < -83))
      throw invalidSourceRecord;
    Object.assign(location, { latitude, longitude });
  }
  await link('property_has_location', 'property', await entity('location', location));
  // The assessor publishes all transfers, including unqualified and zero-dollar rows.
  const history = d.saleshistory
    .map((s) => {
      const day = s.Sale_Date?.split(' ')[0];
      if (
        !/^\d{4}-\d\d-\d\d$/.test(day) ||
        new Date(day).toISOString().slice(0, 10) !== day ||
        s.saledate !== day.slice(5) + '-' + day.slice(0, 4)
      )
        throw invalidSourceRecord;
      const sale = { ownership_transfer_date: day };
      if (s.SalePrice != null && s.SalePrice !== '') {
        if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s.SalePrice))
          throw Error('Invalid sale price');
        sale.purchase_price_amount = Number(s.SalePrice.replaceAll(',', ''));
      }
      return sale;
    })
    .sort((a, b) => b.ownership_transfer_date.localeCompare(a.ownership_transfer_date));

  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier }));
  // Retain a complete single exterior ring. The geometry schema has no holes or nested polygons.
  if (d.shape) {
    const wkt = /^MULTIPOLYGON\(\(\(([^()]+)\)\)\)$/.exec(d.shape);
    if (!wkt) throw Error('Unsupported parcel geometry');
    const polygon = wkt[1].split(',').map((t) => {
      const [longitude, latitude, ...rest] = t.trim().split(/\s+/).map(Number);
      if (rest.length || !(latitude > 33 && latitude < 35 && longitude > -86 && longitude < -83))
        throw invalidSourceRecord;
      return { longitude, latitude };
    });
    if (polygon.length < 4 || JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)))
      throw Error('Unclosed parcel');
    await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }));
  }
  if (Number(d.TOTALACRES) > 0) {
    const acres = Number(d.TOTALACRES);
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_type: null,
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
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560),
      }),
    );
  }
  if (d.imprv.length) {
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
      number_of_buildings: d.imprv.length,
    };
    for (const [i, b] of d.imprv.entries()) {
      const story = /^(\d+(?:\.\d+)?) Story$/.exec(b.stories);
      const wall = {
        'Face Brick': 'Brick',
        'Wood on Sheathing or Plywood': 'Wood Siding',
        'Vinyl Siding': 'Vinyl Siding',
        Stucco: 'Stucco',
      }[b.extwall_desc];
      const attributes = {};
      if (story) attributes.number_of_stories = Number(story[1]);
      if (wall) attributes.exterior_wall_material_primary = wall;
      if (d.imprv.length === 1) Object.assign(structure, attributes);
      // Only the reported residential living area and its habitable rooms are represented.
      const area = Number(b.living_area?.replaceAll(',', ''));
      if (b.DIGCLASS !== 'R' || !Number.isSafeInteger(area) || area <= 0)
        throw invalidSourceRecord;
      function space(space_type, n) {
        return {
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
          space_type,
          space_type_index: String(n),
          building_number: i + 1,
          is_finished: true,
          is_exterior: false,
        };
      }
      const layout = { ...space('Building', i + 1), livable_area_sq_ft: area };
      if (/^(?:1[6789]|20)\d\d$/.test(b.year_built)) layout.built_year = Number(b.year_built);
      const building = await entity('layout', layout, '_building_' + i);
      await link('property_has_layout', 'property', building);
      if (d.imprv.length > 1 && Object.keys(attributes).length)
        await link(
          'layout_has_structure',
          building,
          await entity(
            'structure',
            { ...structure, number_of_buildings: 1, ...attributes },
            '_building_' + i,
          ),
        );
      for (const [key, type] of [
        ['bedrooms', 'Bedroom'],
        ['baths', 'Full Bathroom'],
        ['halfbaths', 'Half Bathroom / Powder Room'],
      ]) {
        if (b[key] == null || b[key] === '') continue;
        if (!/^\d{1,2}$/.test(b[key])) throw Error('Invalid reported rooms');
        for (let n = 1; n <= Number(b[key]); n++)
          await link(
            'layout_has_layout',
            building,
            await entity('layout', space(type, n), '_' + key + '_' + i + '_' + n),
          );
      }
    }
    await link('property_has_structure', 'property', await entity('structure', structure));
  }
  for (const [i, sale] of history.entries())
    await link(
      'property_has_sales_history',
      'property',
      await entity('sales_history', sale, '_' + (i + 1)),
    );
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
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
