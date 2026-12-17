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
  const value = (v) => (clean(v) && clean(v) !== 'NONE' ? clean(v) : null);
  await add(
    'location',
    'location',
    {
      lot: value(p.LOT),
      block: value(p.BLOCK),
      township: value(p.TOWNSHIP),
      range: value(p.RANGE),
      section: value(p.SECTION),
      latitude: p.latitude,
      longitude: p.longitude,
    },
    'parcel',
  );
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');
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
    await link('property_has_utility', 'property', 'utility');
  }
  await add('parcel', 'parcel', { parcel_identifier: id }, 'parcel');
  const points = await layer('sales', 'Sales_Point_open_data/FeatureServer/1', 'PARCELNO');
  const ledger = await layer('ledger', 'Sales2/FeatureServer/18', 'accountno');
  const transfers = new Map();
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  for (const r of points) {
    if (
      r.PARCELNO !== id ||
      r.ACCOUNTNO !== p.ACCOUNTNO ||
      clean(r.PROPERTYADDRESS) !== street ||
      clean(r.PROPERTYCITY) !== address.city_name ||
      !r.RECEPTIONNO ||
      transfers.has(r.RECEPTIONNO) ||
      !Number.isFinite(r.SALEDATE)
    )
      throw Error('Mismatched or duplicate sale');
    transfers.set(r.RECEPTIONNO, { ...r, origin: 'sales', sources: ['sales'] });
  }
  // Sales2 includes pre-map history and no-consideration deeds. Join by
  // reception, not date. Ignore subdivision plats and placeholder sale dates.
  const seen = new Set();
  for (const r of ledger) {
    if (r.accountno !== p.ACCOUNTNO || !r.recptno || seen.has(r.recptno))
      throw Error('Conflicting account ledger');
    seen.add(r.recptno);
    if (r.deedtype === 'PLT' || !Number.isFinite(r.saledt) || day(r.saledt) === '1900-01-01')
      continue;
    const point = transfers.get(r.recptno);
    if (point) {
      if (
        day(point.SALEDATE) !== day(r.saledt) ||
        point.SALEPRICE !== r.salep ||
        clean(point.DEEDCODE) !== clean(r.deedtype)
      )
        throw Error('Sales sources disagree');
      point.sources.push('ledger');
    } else if (/^(?:SWD|WD|QC|QCD|BSD|PRD)[EN]?$/.test(r.deedtype)) {
      transfers.set(r.recptno, {
        RECEPTIONNO: r.recptno,
        SALEDATE: r.saledt,
        SALEPRICE: r.salep,
        DEEDCODE: r.deedtype,
        GRANTOR: r.grantor,
        GRANTEE: r.grantee,
        origin: 'ledger',
        sources: ['ledger'],
        excluded: r.excludereason,
      });
    }
  }
  const ordered = [...transfers.values()].sort(
    (x, y) => y.SALEDATE - x.SALEDATE || Number(y.RECEPTIONNO) - Number(x.RECEPTIONNO),
  );
  for (const [i, row] of ordered.entries()) {
    const sale = { ownership_transfer_date: day(row.SALEDATE) };
    // Multi-account consideration belongs to the transaction as a whole.
    if (
      (row.AccountsInSale === 1 || (row.origin === 'ledger' && !row.excluded)) &&
      Number.isFinite(row.SALEPRICE) &&
      row.SALEPRICE > 0
    )
      sale.purchase_price_amount = row.SALEPRICE;
    const key = i === 0 ? 'sales_history' : 'sales_history_' + i;
    await add('sales_history', key, sale, ...row.sources);
    await link('property_has_sales_history', 'property', key);
    const deed = { instrument_number: row.RECEPTIONNO };
    const kind = {
      WD: 'Warranty Deed',
      SWD: 'Special Warranty Deed',
      QCD: 'Quitclaim Deed',
      QCN: 'Quitclaim Deed',
      WDN: 'Warranty Deed',
      SWDN: 'Special Warranty Deed',
    }[clean(row.DEEDCODE)];
    if (kind) deed.deed_type = kind;
    await add('deed', 'deed_' + i, deed, row.origin);
    await link('sales_history_has_deed', key, 'deed_' + i);
    // These are parties to a sale. Only the separate owner roll establishes ownership.
    for (const raw of new Set(
      [row.GRANTOR, row.GRANTEE].flatMap((v) => clean(v).split(/\s*;\s*/)),
    )) {
      // Do not infer a missing surname in a shared-name entry.
      const party = await identify(
        / &($| )/.test(raw) && !/\b(?:LLC|INC|CORP)\b/.test(raw) ? raw.split(/ &(?:$| )/)[0] : raw,
        row.origin,
      );
      if (party) await link('sales_history_has_' + party.type, key, party.name);
    }
  }
  async function identify(raw, source) {
    const words = clean(raw).split(' ');
    let type, data;
    if (/\b(?:LLC|INC|CORP|LP|BANK|COMPANY|UNIVERSITY|CONSTRUCTION|ASSOCIATION)\b/.test(raw)) {
      type = 'company';
      data = { name: clean(raw), sunbiz_document_number: null };
    } else {
      if (
        !/^[A-Z]+(?:[-'][A-Z]+)*(?: [A-Z]+(?:[-'][A-Z]+)*){1,2}$/.test(clean(raw)) ||
        /\b(?:AND|TRUST|ESTATE|JR|SR|II|III|IV)\b/.test(raw)
      )
        return null;
      const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
      type = 'person';
      data = {
        birth_date: null,
        first_name: null,
        last_name: null,
        middle_name: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      };
      data.last_name = title(words[0]);
      data.first_name = title(words[1]);
      data.middle_name = words[2] ? title(words[2]) : null;
    }
    const name = type + '_' + ++serial;
    await add(type, name, data, source);
    return { type, name };
  }
  const owners = await layer('owners', 'Mobile_Parcel_View/FeatureServer/0', 'PARCEL');
  const primary = owners.filter((o) => o.primaryowner === 1);
  if (
    primary.length !== 1 ||
    clean(primary[0].ownername1) !== clean(p.NAME) ||
    owners.some(
      (o) =>
        o.PARCEL !== id ||
        o.accountno !== p.ACCOUNTNO ||
        clean(o.SITUS) !== clean(p.SITUS) ||
        o.Taxyear !== primary[0].Taxyear,
    )
  )
    throw Error('Conflicting ownership snapshot');
  for (const owner of owners) {
    const party = await identify(clean(owner.ownername1), 'owners');
    if (!party) continue;
    await link(party.type + '_has_property', party.name, 'property');
    // No address is assigned to a secondary owner with blank mailing fields.
    if (
      clean(owner.mailaddress1) === street &&
      !clean(owner.mailaddress2) &&
      clean(owner.mailcity) === address.city_name &&
      owner.mailstate === 'CO' &&
      owner.mailzipcode === p.ZIPCODE
    ) {
      await link(party.type + '_has_mailing_address', party.name, 'normalized_address');
      await link(
        'normalized_address_has_source_http_request',
        'normalized_address',
        requests.owners,
      );
    }
  }
  const o = primary[0];
  // Use the explicitly dated roll. The live parcel feed may already show
  // the next year's assessed values, even if actual values are unchanged.
  const tax = {
    tax_year: Number(o.Taxyear),
    millage_rate: o.Totalmilllevy,
    property_assessed_value_amount: o.Assessedval,
    property_market_value_amount: o.Actualval,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  const sources = ['owners'];
  if (o.Actualval === p.TOTALACT && p.LANDACT + p.IMPACT === p.TOTALACT) {
    tax.property_land_amount = p.LANDACT;
    tax.property_building_amount = p.IMPACT;
    sources.push('parcel');
  }
  await add('tax', 'tax', tax, ...sources);
  await link('property_has_tax', 'property', 'tax');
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
  lot.lot_size_acre = a.LANDNETACRECOUNT;
  lot.lot_area_sqft = a.LANDNETSF;
  await add('lot', 'lot', lot, 'account');
  for (const key of ['parcel', 'layout', 'structure', 'lot'])
    await link('property_has_' + key, 'property', key);
  await link('layout_has_structure', 'layout', 'structure');
  async function room(type, index, size, finished) {
    const key = 'layout_' + ++serial;
    await add('layout', key, layout(type, index, size, finished), 'account');
    await link('property_has_layout', 'property', key);
    await link('layout_has_layout', 'layout', key);
  }
  for (let i = 1; i <= a.BEDROOMCOUNT; i++) await room('Bedroom', i, null, true);
  if (a.BasementSF > 0 && Number.isInteger(a.BasementFinRes)) {
    if (a.BasementFinRes) await room('Basement', 1, a.BasementFinRes, true);
    if (a.BasementSF > a.BasementFinRes)
      await room('Basement', a.BasementFinRes ? 2 : 1, a.BasementSF - a.BasementFinRes, false);
  }
}
