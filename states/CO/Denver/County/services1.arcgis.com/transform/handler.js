const service = 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/';
function situs(p) {
  const zip = p.SITUS_ZIP?.match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !p.SITUS_ADDR_NBR ||
    !p.SITUS_STR_NAME ||
    !zip ||
    p.SITUS_STATE !== 'CO' ||
    p.SITUS_CITY !== 'DENVER' ||
    p.SITUS_ADDRESS_LINE2 ||
    (p.SITUS_UNIT_TYPE && !p.SITUS_UNIT_IDENT)
  )
    throw Error('Incomplete Denver situs');
  const street = [
    p.SITUS_ADDR_NBR,
    p.SITUS_ADDR_NBR_SUFFIX,
    p.SITUS_STR_NAME_PRE_MOD,
    p.SITUS_STR_NAME_PRE_DIR,
    p.SITUS_STR_NAME_PRE_TYPE,
    p.SITUS_STR_NAME,
    p.SITUS_STR_NAME_POST_TYPE,
    p.SITUS_STR_NAME_POST_DIR,
    p.SITUS_STR_NAME_POST_MOD,
    p.SITUS_UNIT_TYPE,
    p.SITUS_UNIT_IDENT,
  ]
    .filter(Boolean)
    .join(' ');
  if (street !== p.SITUS_ADDRESS_LINE1?.trim().replace(/\s+/g, ' '))
    throw Error('Inconsistent parcel address components');
  const suffix = p.SITUS_STR_NAME_POST_TYPE;
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Denver',
    city_name: p.SITUS_CITY,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    street_number: [p.SITUS_ADDR_NBR, p.SITUS_ADDR_NBR_SUFFIX].filter(Boolean).join(' '),
    street_name: [
      p.SITUS_STR_NAME_PRE_MOD,
      p.SITUS_STR_NAME_PRE_TYPE,
      p.SITUS_STR_NAME,
      p.SITUS_STR_NAME_POST_MOD,
    ]
      .filter(Boolean)
      .join(' '),
    street_pre_directional_text: p.SITUS_STR_NAME_PRE_DIR || null,
    street_post_directional_text: p.SITUS_STR_NAME_POST_DIR || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: p.SITUS_UNIT_IDENT || null,
    route_number: null,
  };
}

// Denver indexes plats with the subdivision either before or after the lot and block.
function plat(text) {
  const value = text?.trim().toUpperCase().replace(/\s+/g, ' ') || '';
  const first = value.match(/^L\s*(\d+(?: & \d+)*) BLK\s*(\d+) (.+)$/);
  const last = value.match(/^(.+) (?:B|BLK)\s*(\d+) L\s*(\d+(?: & \d+)*)$/);
  if (!first && !last) return null;
  return first
    ? { lot: first[1], block: first[2], subdivision: first[3] }
    : { lot: last[3], block: last[2], subdivision: last[1] };
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  function request(key) {
    const matches = captures.filter((c) => c.name === key);
    if (matches.length !== 1) throw Error('Missing or duplicate capture ' + key);
    return matches[0].request;
  }
  async function table(key, path, where) {
    const req = request(key);
    if (
      req.method !== 'GET' ||
      req.url !== service + path + '/query' ||
      (where && req.multiValueQueryString?.where?.[0] !== where)
    )
      throw Error('Unexpected query for ' + key);
    const result = JSON.parse(await readCapture(key));
    if (result.error || result.exceededTransferLimit || !Array.isArray(result.features))
      throw Error('Incomplete ' + key);
    return result;
  }
  const parcelPath = 'ODC_PROP_PARCELS_A/FeatureServer/245';
  const layer = await table('parcel', parcelPath);
  const feature = layer.features[0];
  const p = feature?.attributes;
  const id = p?.SCHEDNUM;
  if (
    layer.features.length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{13}$/.test(id) ||
    request('parcel').multiValueQueryString.where[0] !== "SCHEDNUM='" + id + "'" ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier, input.parcel_id].some(
      (x) => x != null && x !== id,
    )
  )
    throw Error('Schedule mismatch');
  const address = situs(p);
  const legal = plat(p.LEGAL_DESC);
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to + '_' + type });
  }
  for (const { name, request } of captures)
    await writeJson('source_http_request_' + name.replace(/-/g, '_'), request);
  async function emit(type, name, entity, ...keys) {
    await writeJson(name, entity);
    for (const key of keys)
      await link(
        type + '_has_source_http_request',
        name,
        'source_http_request_' + key.replace(/-/g, '_'),
      );
  }
  await emit('normalized_address', 'normalized_address', address, 'parcel');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: p.LEGAL_DESC?.trim() || null,
  };
  if (legal) property.subdivision = legal.subdivision;
  if (p.ZONE_10) property.zoning = p.ZONE_10;
  if (p.TOT_UNITS > 0) property.number_of_units = p.TOT_UNITS;
  if (/^SFR\b/i.test(p.D_CLASS_CN)) {
    property.property_usage_type = 'Residential';
    property.structure_form = 'SingleFamilyDetached';
  }
  if (p.RES_ORIG_YEAR_BUILT >= 1000) {
    property.property_structure_built_year = p.RES_ORIG_YEAR_BUILT;
    property.build_status = 'Improved';
  }
  await emit('property', 'property', property, 'parcel');
  const location = {
    township: null,
    range: null,
    section: null,
    lot: legal?.lot || null,
    block: legal?.block || null,
  };
  const rings = feature.geometry?.rings;
  // Derive a map location from the WGS84 parcel extent. The situs X/Y are State Plane feet.
  if (rings?.length && layer.spatialReference?.wkid === 4326) {
    const points = rings.flat();
    const midpoint = (axis) => {
      const values = points.map((point) => point[axis]);
      return (Math.min(...values) + Math.max(...values)) / 2;
    };
    location.longitude = midpoint(0);
    location.latitude = midpoint(1);
  }
  await emit('location', 'location', location, 'parcel');
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');
  const cardPath = 'ODC_real_property_residential_characteristics/FeatureServer/50';
  const cards = (await table('residential', cardPath, "PARID='" + id + "'")).features.map(
    (f) => f.attributes,
  );
  for (const r of cards) {
    if (
      r.PARID !== id ||
      String(r.SITE_NBR) !== address.street_number ||
      r.SITE_NAME !== address.street_name ||
      r.SITE_MODE !== p.SITUS_STR_NAME_POST_TYPE ||
      (r.SITE_DIR && r.SITE_DIR !== address.street_pre_directional_text) ||
      r.SITE_MORE ||
      address.unit_identifier ||
      r.LEGL_DESCRIPTION?.trim() !== p.LEGAL_DESC?.trim()
    )
      throw Error('Conflicting residential card');
  }
  const card = cards[0];
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'parcel', 'residential', 'transfers');
  await link('property_has_parcel', 'property', 'parcel');
  if (rings?.length === 1 && layer.spatialReference?.wkid === 4326) {
    const polygon = rings[0].map(([longitude, latitude]) => ({ longitude, latitude }));
    if (polygon.length < 4 || JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)))
      throw Error('Open parcel boundary');
    await emit('geometry', 'geometry', { polygon }, 'parcel');
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  if (Number.isInteger(p.LAND_AREA) && p.LAND_AREA > 0) {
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
    lot.lot_area_sqft = p.LAND_AREA;
    lot.lot_size_acre = p.LAND_AREA / 43560;
    lot.lot_type =
      p.LAND_AREA > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre';
    await emit('lot', 'lot', lot, 'parcel');
    await link('property_has_lot', 'property', 'lot');
  }
  // Never merge multiple assessment cards into a fictitious single building.
  if (cards.length > 1 || (card && card.OFCARD !== 1))
    throw Error('Multiple residential assessment cards');
  if (card) {
    if (
      card.CCYRBLT !== p.RES_ORIG_YEAR_BUILT ||
      card.AREA_ABG !== p.RES_ABOVE_GRADE_AREA ||
      card.LAND_SQFT !== p.LAND_AREA
    )
      throw Error('Different building or lot details');
    await link('property_has_source_http_request', 'property', 'source_http_request_residential');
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
    if (card.STORY > 0) structure.number_of_stories = card.STORY;
    if (card.PROP_CLASS === 'SINGLE FAMILY RESIDENCE') structure.attachment_type = 'Detached';
    if (
      Number.isInteger(card.BSMT_AREA) &&
      Number.isInteger(card.FBSMT_SQFT) &&
      card.FBSMT_SQFT >= 0 &&
      card.BSMT_AREA >= card.FBSMT_SQFT
    ) {
      structure.finished_basement_area = card.FBSMT_SQFT;
      structure.unfinished_basement_area = card.BSMT_AREA - card.FBSMT_SQFT;
    }
    await emit('structure', 'structure', structure, 'residential');
    await link('property_has_structure', 'property', 'structure');
    let seq = 0;
    // Reported habitable rooms are treated as finished. Do not assign a single finish flag to a partially finished basement.
    async function spaces(type, count, size = null, finished = true) {
      if (!Number.isInteger(count) || count < 0 || count > 100) throw Error('Invalid room count');
      for (let i = 1; i <= count; i++) {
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
          space_type: type,
          space_type_index: String(i),
          size_square_feet: size,
          is_finished: finished,
          is_exterior: false,
        });
        const key = 'layout_' + ++seq;
        await emit('layout', key, layout, 'residential');
        await link('property_has_layout', 'property', key);
        await link('layout_has_structure', key, 'structure');
      }
    }
    if (card.AREA_ABG > 0) await spaces('Living Area', 1, card.AREA_ABG);
    await spaces('Bedroom', card.BED_RMS ?? 0);
    await spaces('Full Bathroom', card.FULL_B ?? 0);
    await spaces('Half Bathroom / Powder Room', card.HLF_B ?? 0);
    if (card.BSMT_AREA > 0 && [0, card.BSMT_AREA].includes(card.FBSMT_SQFT))
      await spaces('Basement', 1, card.BSMT_AREA, card.FBSMT_SQFT === card.BSMT_AREA);
  }
  const parties = new Map();
  async function party(value, source) {
    const name = value?.trim().toUpperCase();
    if (!name) return;
    let data, type;
    if (
      /\b(?:LLC|LTD|CORP|CORPORATION|INC|BANK|COMPANY|ASSOCIATION|LP|GROUP|PARTNERSHIP)\b/.test(
        name,
      )
    ) {
      type = 'company';
      data = { name, sunbiz_document_number: null };
    } else {
      // A single comma is Denver's explicit last,first separator.
      const person = name.match(
        /^([A-Z]+(?:[ '-][A-Z]+)*),\s*([A-Z]+)(?: ([A-Z ]+?))?(?: (JR|SR|II|III|IV))?$/,
      );
      if (!person || /\b(?:TRUST|ESTATE|TRUSTEE|ET AL|AND)\b/.test(name)) return;
      const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) || null;
      const suffix = person[4] || null;
      data = {
        last_name: title(person[1]),
        first_name: title(person[2]),
        middle_name: title(person[3]),
        suffix_name: suffix === 'JR' ? 'Jr.' : suffix === 'SR' ? 'Sr.' : suffix,
        birth_date: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      };
      type = 'person';
    }
    if (!parties.has(name)) {
      const key = type + '_' + (parties.size + 1);
      await writeJson(key, data);
      parties.set(name, { type, key, sources: new Set() });
    }
    const entry = parties.get(name);
    if (!entry.sources.has(source)) {
      await link(type + '_has_source_http_request', entry.key, 'source_http_request_' + source);
      entry.sources.add(source);
    }
    return entry;
  }
  let mailingWritten = false;
  if (p.OWNER_NAME && card?.OWNER && p.OWNER_NAME !== card.OWNER)
    throw Error('Assessor owner conflict');
  const owners = new Set([p.OWNER_NAME, card?.OWNER, card?.CO_OWNER].filter(Boolean));
  for (const name of owners) {
    const owner = await party(name, name === p.OWNER_NAME ? 'parcel' : 'residential');
    if (!owner) continue;
    if (name === card?.OWNER || name === card?.CO_OWNER) await party(name, 'residential');
    await link(owner.type + '_has_property', owner.key, 'property');
    // Keep a separate mailing address when the published line omits the situs prefix.
    const line = p.OWNER_ADDRESS_LINE1?.trim();
    const noPrefix = [address.street_number, address.street_name, p.SITUS_STR_NAME_POST_TYPE]
      .filter(Boolean)
      .join(' ');
    if (
      p.OWNER_CITY === address.city_name &&
      p.OWNER_STATE === address.state_code &&
      p.OWNER_ZIP === p.SITUS_ZIP &&
      !p.OWNER_ADDRESS_LINE2 &&
      (line === p.SITUS_ADDRESS_LINE1 || line === noPrefix)
    ) {
      let dest = 'normalized_address';
      if (line !== p.SITUS_ADDRESS_LINE1) {
        dest = 'normalized_address_mailing';
        if (!mailingWritten) {
          await emit(
            'normalized_address',
            dest,
            { ...address, street_pre_directional_text: null },
            'parcel',
          );
          mailingWritten = true;
        }
      }
      await link(owner.type + '_has_mailing_address', owner.key, dest);
    } else if (line && !p.OWNER_ADDRESS_LINE2 && p.OWNER_CITY && /^[A-Z]{2}$/.test(p.OWNER_STATE)) {
      const m = line.match(
        /^(\d+[A-Z]?) (?:([NSEW]) )?([A-Z0-9 '-]+?) (ST|AVE|DR|CT|PL|BLVD|WAY|RD|LN|PKWY|CIR)$/,
      );
      const zip = p.OWNER_ZIP?.match(/^(\d{5})(?:-(\d{4}))?$/);
      if (m && zip && !/\b(?:N|E|W|S|NE|NW|SW|SE)\b/.test(m[3])) {
        const dest = 'normalized_address_mailing';
        if (!mailingWritten) {
          await emit(
            'normalized_address',
            dest,
            {
              country_code: 'US',
              state_code: p.OWNER_STATE,
              city_name: p.OWNER_CITY,
              postal_code: zip[1],
              plus_four_postal_code: zip[2] || null,
              street_number: m[1],
              street_name: m[3],
              street_pre_directional_text: m[2] || null,
              street_post_directional_text: null,
              street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
              unit_identifier: null,
              route_number: null,
            },
            'parcel',
          );
          mailingWritten = true;
        }
        await link(owner.type + '_has_mailing_address', owner.key, dest);
      }
    }
  }
  const salesPath = 'ODC_real_property_sales_and_transfers/FeatureServer/51';
  const transfers = (await table('transfers', salesPath, 'PARID=' + id)).features.map(
    (x) => x.attributes,
  );
  const counts = new Map();
  for (const { name } of captures.filter((c) => c.name.startsWith('counts-'))) {
    const data = await table(name, salesPath);
    for (const { attributes: r } of data.features) {
      if (counts.has(r.RECEPTION_NUM) || !Number.isInteger(r.parcel_count) || r.parcel_count < 1)
        throw Error('Invalid reception totals');
      counts.set(r.RECEPTION_NUM, { count: r.parcel_count, key: name });
    }
  }
  function date(r) {
    const digits = String(r.SALE_YEAR) + String(r.SALE_MONTHDAY).padStart(4, '0');
    if (!/^\d{8}$/.test(digits)) throw Error('Missing transfer date');
    const iso = digits.slice(0, 4) + '-' + digits.slice(4, 6) + '-' + digits.slice(6);
    if (new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) !== iso)
      throw Error('Invalid transfer date');
    return iso;
  }
  transfers.sort((a, b) => date(b).localeCompare(date(a)) || b.RECEPTION_NUM - a.RECEPTION_NUM);
  // The parcel summary may only report a subset of instruments. If the
  // same reception appears on both sources its dates and price must agree.
  const summary = transfers.find((r) => String(r.RECEPTION_NUM) === p.RECEPTION_NUM);
  if (
    summary &&
    ((p.SALE_DATE != null && date(summary) !== new Date(p.SALE_DATE).toISOString().slice(0, 10)) ||
      (p.SALE_PRICE != null && summary.SALE_PRICE !== p.SALE_PRICE))
  )
    throw Error('Assessor transfer mismatch');
  const seen = new Set();
  for (const [i, r] of transfers.entries()) {
    if (
      !Number.isSafeInteger(r.PARID) ||
      String(r.PARID).padStart(13, '0') !== id ||
      !Number.isSafeInteger(r.RECEPTION_NUM) ||
      !counts.has(r.RECEPTION_NUM) ||
      seen.has(r.RECEPTION_NUM)
    )
      throw Error('Unmatched or duplicate transfer');
    seen.add(r.RECEPTION_NUM);
    const { count, key } = counts.get(r.RECEPTION_NUM);
    const sale = { ownership_transfer_date: date(r) };
    // Zero-dollar transfers do not establish a purchase price. A bulk deed does not allocate a price to this parcel.
    if (count === 1 && r.SALE_PRICE > 0) sale.purchase_price_amount = r.SALE_PRICE;
    const name = 'sales_history_' + (i + 1);
    await emit('sales_history', name, sale, 'transfers', key);
    await link('property_has_sales_history', 'property', name);
    const deed = { instrument_number: String(r.RECEPTION_NUM) };
    const kind = {
      WD: 'Warranty Deed',
      SW: 'Special Warranty Deed',
      QC: 'Quitclaim Deed',
      PR: 'Personal Representative Deed',
      PT: "Trustee's Deed",
    }[r.INSTRUMENT];
    if (kind) deed.deed_type = kind;
    const deedKey = 'deed_' + (i + 1);
    await emit('deed', deedKey, deed, 'transfers');
    await link('sales_history_has_deed', name, deedKey);
    // The relationship schema records participation but has no grantor/grantee role.
    for (const value of new Set([r.GRANTOR, r.GRANTEE])) {
      const participant = await party(value, 'transfers');
      if (participant) await link('sales_history_has_' + participant.type, name, participant.key);
    }
  }
}
