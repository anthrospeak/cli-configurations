const base = 'https://apps.larimer.org/api/assessor2/';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
const parcelId = (id) => typeof id === 'string' && /^(?!0{10})\d{10}$/.test(id);
function query(name, id, account) {
  if (name === 'property')
    return {
      method: 'GET',
      url: base + 'property/',
      multiValueQueryString: { prop: ['property'], parcel: [id] },
    };
  const year = name.match(/^levies(\d{4})$/)?.[1];
  return {
    method: 'GET',
    url: base + (year || name === 'propinfo' ? 'treasurer/' : ''),
    multiValueQueryString: {
      prop: [year ? 'taxdist' : name],
      accountno: [account],
      ...(year ? { yr: [year] } : {}),
    },
  };
}
function records(data) {
  if (!Array.isArray(data?.columns) || data.error || data.truncated)
    throw Error('Invalid assessor response');
  if (data.records === null && !data.columns.length) return [];
  if (
    !Array.isArray(data.records) ||
    data.records.length >= 500 ||
    data.records.some((r) => data.columns.some((k) => !Object.hasOwn(r, k)))
  )
    throw Error('Incomplete assessor rows');
  return data.records;
}
function identify(rows, id) {
  const r = rows[0];
  if (
    rows.length !== 1 ||
    !parcelId(id) ||
    r.parcelnb !== id ||
    !/^R\d{7}$/.test(r.accountno) ||
    r.accountno !== 'R' + r.schedulenum ||
    r.protected ||
    !clean(r.locationaddress)
  )
    throw invalidSourceRecord;
  return r;
}
function verify(rows, r) {
  const a = rows[0];
  if (
    rows.length !== 1 ||
    a.parcelnb !== r.parcelnb ||
    a.accountno !== r.accountno ||
    a.schedulenum !== r.schedulenum ||
    a.status !== 'A' ||
    a.field1 ||
    !['', '0'].includes(clean(a.mhspace)) ||
    clean(a.locationaddress) !== clean(r.locationaddress) ||
    clean(a.locationcity) !== clean(r.locationcity) ||
    a.locationzipcode !== r.zipcode ||
    a.taxarea !== r.taxarea ||
    clean(a.ownername1) !== clean(r.ownername1)
  )
    throw invalidSourceRecord;
  return a;
}
function receiptQuery(number) {
  if (typeof number !== 'string' || !/^\d{5,13}$/.test(number))
    throw Error('Invalid reception number');
  return {
    method: 'GET',
    url: base + 'treasurer/',
    multiValueQueryString: { prop: ['doc'], receipts: [number] },
  };
}
function normalize(street, town, postal) {
  const text = (x) =>
    String(x ?? '')
      .toUpperCase()
      .trim()
      .replace(/\s+/g, ' ');
  const city = text(town),
    zip = text(postal),
    line = text(street);
  const invalid =
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|PENDING|UNNAMED|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|NO LOCATION|UNINCORPORATED|N A|NA|NOT APPLICABLE|NOT PROVIDED|REDACTED|WITHHELD|UNDEFINED|NOT AVAILABLE|NO NAME|PO BOX|P O BOX|UNK)\b/;
  if (
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    invalid.test(city) ||
    invalid.test(line) ||
    !/^8[01]\d{3}(?:-?\d{4})?$/.test(zip)
  )
    throw Error('Missing or invalid Colorado situs');
  const parts = line.match(
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:# *|UNIT |APT |SUITE |STE )([A-Z0-9-]+))?$/,
  );
  if (!parts || (parts[3] && /^(?:0+|-+)$/.test(parts[3]))) throw Error('Invalid house or unit');
  const words = parts[2].split(' ');
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : null;
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null;
  const suffix =
    'Ave St Blvd Dr Ct Ln Way Rd Cir Pl Pkwy Ter Trl Loop Hwy Pt Run Path Aly Sq Xing Vis Cv Pass Rdg Grv Vw Bnd Cres Hts Gln'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1));
  if (suffix) words.pop();
  const name = words.join(' ');
  if (
    !/^[A-Z0-9][A-Z0-9' -]*$/.test(name) ||
    /^0+$/.test(name) ||
    (direction.test(name) && !suffix) ||
    /\b(?:UNIT|APT|STE|SUITE|SPACE|BLDG|LOT|BOX|TRLR)\b/.test(name) ||
    (!suffix && !/^(?:COUNTY ROAD|STATE HIGHWAY|HIGHWAY|US HIGHWAY) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Larimer',
    street_number: parts[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: parts[3] || null,
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.length > 5 ? zip.slice(-4) : null,
    route_number: null,
  };
}
function amount(x) {
  if (typeof x !== 'string' || !/^\d*\.?\d+$/.test(x) || !Number.isFinite(Number(x)))
    throw Error('Invalid numeric evidence');
  return Number(x);
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures;
  const id = caps.find((c) => c.name === 'property')?.request?.multiValueQueryString?.parcel?.[0];
  if (
    !parcelId(id) ||
    [input.parcel_id, input.parcel?.parcel_identifier, input.captures.request_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const requests = {};
  let n = 0;
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++n, type, from, to });
  async function save(type, name, body, ...sources) {
    await writeJson(name, body);
    for (const s of sources) await link(type + '_has_source_http_request', name, requests[s]);
  }
  let account;
  async function read(name) {
    if (requests[name]) throw Error('Repeated source ' + name);
    const c = caps.find((c) => c.name === name),
      req = c?.request;
    const expected = name.startsWith('receipt')
      ? receiptQuery(name.slice(7))
      : query(name, id, account);
    const q = req?.multiValueQueryString;
    if (
      req?.method !== 'GET' ||
      req.url !== expected.url.replace(/\/$/, '') ||
      !q ||
      Object.keys(q).length !== Object.keys(expected.multiValueQueryString).length ||
      Object.entries(expected.multiValueQueryString).some(
        ([key, [v]]) => !Array.isArray(q[key]) || q[key].length !== 1 || q[key][0] !== v,
      )
    )
      throw Error('Invalid ' + name + ' request');
    if (!input.capture_documents[name]) throw Error('Missing embedded source');
    const source = 'source_http_request_' + name;
    requests[name] = source;
    await writeJson(source, req);
    await link('source_http_request_has_source_document', source, input.capture_documents[name]);
    return records(JSON.parse(await readCapture(name)));
  }
  const r = identify(await read('property'), id);
  account = r.accountno;
  if ((await read('field1')).length) throw Error('Withheld account');
  const a = verify(await read('detail'), r);
  const sites = await read('multiple');
  if (
    sites.length !== 1 ||
    sites.some(
      (s) =>
        clean(s.locationaddress) !== clean(a.locationaddress) ||
        clean(s.mhspace) !== clean(a.mhspace),
    )
  )
    throw Error('Ambiguous situs');
  const address = normalize(a.locationaddress, a.locationcity, a.locationzipcode);
  const legal = a.legalsearch?.trim() || null;
  const grid = clean(a.subdivisiondescr).match(/^S(\d+) T(\d+) R(\d+)$/);
  const location = {
    block: clean(legal).match(/\bBL(?:OC)?K ([\w-]+)\b/)?.[1] || null,
    lot: clean(legal).match(/^LOT ([\w-]+)(?:,|$| EX )/)?.[1] || null,
    section: grid?.[1] || null,
    township: grid?.[2] || null,
    range: grid?.[3] || null,
  };
  if (a.lat || a.lng) {
    const latitude = Number(a.lat),
      longitude = Number(a.lng);
    if (!(latitude > 39 && latitude < 42 && longitude > -107 && longitude < -104))
      throw invalidSourceRecord;
    Object.assign(location, { latitude, longitude });
  }
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type:
      {
        'SINGLE FAMILY RESIDENTIAL': 'SingleFamily',
        DUPLEX: 'Duplex',
        TOWNHOUSE: 'Townhouse',
        CONDOMINIUM: 'Condominium',
      }[clean(r.occdescr)] || 'LandParcel',
  };
  if (['Residential', 'Commercial', 'Agricultural', 'Industrial'].includes(a.accttype))
    property.property_usage_type = a.accttype;
  if (!grid && a.subdivisiondescr) property.subdivision = a.subdivisiondescr.trim();
  async function core(...sources) {
    await save('property', 'property', property, 'property', 'detail', ...sources);
    await save(
      'normalized_address',
      'normalized_address',
      address,
      'property',
      'detail',
      'multiple',
    );
    await link('property_has_address', 'property', 'normalized_address');
    await save('location', 'location', location, 'detail');
    await link('property_has_location', 'property', 'location');
  }
  function complete() {
    if (caps.length !== Object.keys(requests).length) throw Error('Unexpected captures');
  }
  const buildings = await read('improvement'),
    details = await read('impdtl'),
    land = await read('landatt'),
    values = await read('valuedetail');
  const b = buildings[0];
  if (
    buildings.length > 1 ||
    r.bldgid !== (b?.bldgid ?? null) ||
    details.some((d) => d.bldgid !== b?.bldgid) ||
    (b && clean(r.occdescr) !== clean(b.occdescr))
  )
    throw Error('Building identity or occupancy conflict');
  if (
    values.length &&
    r.value != null &&
    Math.round(values.reduce((total, v) => total + amount(v.actval), 0) * 100) !==
      Math.round(amount(r.value) * 100)
  )
    throw invalidSourceRecord;
  const plots = values.filter((x) => x.valuetype === 'Land');
  if (b) {
    property.build_status = 'Improved';
    if (b.bltasdescr === 'Modular') property.structure_form = 'Modular';
    for (const [src, key] of [
      ['yrblt', 'property_structure_built_year'],
      ['adjyrblt', 'property_effective_built_year'],
    ]) {
      if (/^(?:1[6789]|20)\d{2}$/.test(b[src])) property[key] = Number(b[src]);
    }
    const count = Number(b.units);
    if (Number.isSafeInteger(count) && count > 0) {
      property.number_of_units = count;
      if (count <= 4) property.number_of_units_type = ['One', 'Two', 'Three', 'Four'][count - 1];
    }
  } else if (
    values.length &&
    values.every(
      (v) => v.valuetype === 'Land' && /\b(?:UNIMP|VACANT|UNIMPROVED)\b/i.test(v.abstdescr),
    )
  ) {
    property.build_status = 'VacantLand';
    property.property_type = 'VacantLand';
  } else if (plots.length && plots.every((v) => /\b(?:FARM|GRAZING)\b/i.test(v.abstdescr)))
    property.property_usage_type = 'Agricultural';
  await core('improvement', 'valuedetail');
  await save('parcel', 'parcel', { parcel_identifier: id }, 'detail', 'property');
  await link('property_has_parcel', 'property', 'parcel');
  if (location.latitude) {
    await save(
      'geometry',
      'geometry',
      { latitude: location.latitude, longitude: location.longitude },
      'detail',
    );
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  if (plots.length) {
    const sqft = plots.reduce((s, x) => s + amount(x.sqft), 0);
    const acres = Math.round(plots.reduce((s, x) => s + amount(x.acres), 0) * 1e6) / 1e6;
    if (sqft || acres) {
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
      if (sqft && Number.isInteger(sqft)) lot.lot_area_sqft = sqft;
      if (acres) lot.lot_size_acre = acres;
      lot.lot_type = (sqft ? sqft > 10890 : acres > 0.25)
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre';
      await save('lot', 'lot', lot, 'valuedetail');
      await link('property_has_lot', 'property', 'lot');
    }
  }
  const util = {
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
  function attribute(name) {
    const matches = land.filter((l) => l.attribute === name);
    if (matches.length > 1) return null;
    return clean(matches[0]?.attributedescr).replace(/ LC$/, '');
  }
  util.water_source_type = { PUBLIC: 'Public', WELL: 'Well' }[attribute('Water')] || null;
  util.sewer_type = { PUBLIC: 'Public', SEPTIC: 'Septic' }[attribute('Sewer')] || null;
  if (attribute('Utilities') === 'ELECTRICITY' || attribute('Power Source') === 'ELECTRICITY')
    util.public_utility_type = 'ElectricityAvailable';
  if (b) {
    const st = {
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
    st.number_of_buildings = buildings.length;
    if (Number(b.stories) > 0) st.number_of_stories = amount(b.stories);
    if (b.bltasdescr === 'Ranch') st.architectural_style_type = 'Ranch';
    if (['Gable', 'Hip', 'Flat', 'Shed', 'Gambrel', 'Mansard'].includes(b.rooftype))
      st.roof_design_type = b.rooftype;
    if (
      ['Wood Shake', 'Wood Shingle', 'Natural Slate', 'Concrete Tile', 'Clay Tile'].includes(
        b.roofcover,
      )
    )
      st.roof_covering_material = b.roofcover;
    if (/^Comp(?:osition)? Shingle/.test(b.roofcover)) st.roof_material_type = 'Composition';
    if (/^Wood (Shake|Shingle)$/.test(b.roofcover)) st.roof_material_type = 'Wood';
    if (b.roofcover === 'Metal') st.roof_material_type = 'Metal';
    if (['Drywall', 'Plaster', 'Wood Paneling'].includes(b.interior))
      st.interior_wall_surface_material_primary = b.interior;
    if (
      ['Stucco', 'Brick', 'Log', 'Wood Siding', 'Vinyl Siding', 'Concrete Block'].includes(
        b.exterior,
      )
    )
      st.exterior_wall_material_primary = b.exterior;
    if (['Poured Concrete', 'Concrete Block', 'Brick', 'Stone'].includes(b.foundation))
      st.foundation_material = b.foundation;
    if (b.hvacdescr === 'Electric Baseboard') {
      util.heating_system_type = 'Baseboard';
      util.heating_fuel_type = 'Electric';
    }
    if (b.hvacdescr === 'Heat Pump') util.heating_system_type = 'HeatPump';
    if (b.hvacdescr === 'Central Air Conditioning') util.cooling_system_type = 'CentralAir';

    // Counts and fixture totals do not establish finish. Only the expressly
    // finished basement area can support a finished space.
    const basement = Number(b.bsmntsf),
      finished = Number(b.bsmntsffin);
    const areas = details.filter(
      (d) => d.detailtype === 'Basement' && d.detaildescr === 'Finished',
    );
    if (
      finished > basement ||
      (areas.length && areas.reduce((s, d) => s + amount(d.units), 0) !== finished)
    )
      throw invalidSourceRecord;
    if (
      basement > 0 &&
      clean(b.bsmntsffin) &&
      finished >= 0 &&
      Number.isInteger(finished) &&
      Number.isInteger(basement)
    ) {
      st.finished_basement_area = finished;
      st.unfinished_basement_area = basement - finished;
    }
    await save('structure', 'structure', st, 'improvement', 'impdtl');
    await link('property_has_structure', 'property', 'structure');
    if (finished > 0 && finished === basement && areas.length && /^[1-9]\d*$/.test(b.bldgid)) {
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
        space_type: 'Basement',
        space_type_index: '1',
        size_square_feet: finished,
        is_exterior: false,
        is_finished: true,
        building_number: Number(b.bldgid),
      });
      await save('layout', 'layout', layout, 'improvement', 'impdtl');
      await link('property_has_layout', 'property', 'layout');
      await link('layout_has_structure', 'layout', 'structure');
    }
  }
  if (Object.values(util).some((v) => v != null)) {
    await save('utility', 'utility', util, 'landatt', 'improvement', 'impdtl');
    await link('property_has_utility', 'property', 'utility');
  }
  // Slash-separated joint owners and ambiguous entities remain in the capture.
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  async function party(raw, key, source) {
    const name = clean(raw);
    if (!name || /\b(?:REDACTED|UNKNOWN|WITHHELD|PROTECTED|ESTATE|ET AL)\b/.test(name)) return;
    if (/\b(?:LLC|INC|LTD|CORP|CORPORATION|LLP)$/.test(name)) {
      await save('company', 'company_' + key, { name, sunbiz_document_number: null }, source);
      return 'company';
    }
    const m = name.match(
      /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: ([A-Z][A-Z'-]*(?: [A-Z][A-Z'-]*)?))?$/,
    );
    if (
      !m ||
      /\b(?:AND|OF|STATE|DIVISION|CO|COMPANY|BANK|ASSOCIATION|TRUST|COUNTY|LIMITED|LLC|HEIRS|CITY|SCHOOL|DISTRICT|CORP|FOUNDATION|GROUP|PARTNERS|CHURCH)\b/.test(
        name,
      )
    )
      return;
    let middle = m[3] || '';
    const suffix = middle.match(/\b(JR|SR|II|III|IV)$/)?.[1];
    if (suffix) middle = middle.slice(0, -suffix.length).trim();
    await save(
      'person',
      'person_' + key,
      {
        last_name: title(m[1]),
        first_name: title(m[2]),
        middle_name: middle ? title(middle) : null,
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix || null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      source,
    );
    return 'person';
  }
  let mailing;
  if (
    !a.mailaddress1 &&
    a.mailstate === 'CO' &&
    a.mailaddress2 &&
    !/^P\.? *O\.? BOX/i.test(a.mailaddress2)
  ) {
    try {
      mailing = normalize(a.mailaddress2, a.mailcity, a.mailzipcode);
      delete mailing.county_name;
    } catch {}
  }
  let mailSaved = false;
  for (const [i, name] of [a.ownername1, a.ownername2].entries()) {
    const suffix = 'owner_' + i;
    const type = await party(name, suffix, 'detail');
    if (!type) continue;
    const key = type + '_' + suffix;
    await link(type + '_has_property', key, 'property');
    if (mailing) {
      if (!mailSaved)
        await save('normalized_address', 'normalized_address_mail', mailing, 'detail');
      mailSaved = true;
      await link(type + '_has_mailing_address', key, 'normalized_address_mail');
    }
  }
  const transfers = await read('sales');
  const seen = new Set();
  transfers.sort((x, y) => y.saledt.localeCompare(x.saledt));
  for (const [i, t] of transfers.entries()) {
    const { saledt: day, recptno: number } = t;
    if (
      !/^\d{4}-\d\d-\d\d$/.test(day) ||
      day <= '1900-01-01' ||
      new Date(day).toISOString().slice(0, 10) !== day ||
      (number && seen.has(number))
    )
      throw invalidSourceRecord;
    seen.add(number);
    const receipt = 'receipt' + number;
    const parties = number ? await read(receipt) : [];
    if (parties.some((p) => p.XXCFN !== number || p.ID !== parties[0].ID))
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: day };
    const price = t.salep == null ? null : amount(t.salep);
    const multi =
      t.multi_parcel === true ||
      t.multi_parcel === 'Y' ||
      parties.some((p) =>
        /\b(?:MULTIPLE|PARCELS|LOTS|TRACTS|ETAL|ET AL)\b|\bLOT:\s*\d+\s*(?:[,&-]|AND |THRU |TO )|\bLOT:.*\bLOT:/i.test(
          p.DOCLEGAL || '',
        ),
      );
    if (!multi && price > 0) sale.purchase_price_amount = price;
    const key = 'sales_history_' + i;
    await save('sales_history', key, sale, 'sales', ...(parties.length ? [receipt] : []));
    await link('property_has_sales_history', 'property', key);
    const kind = {
      WD: 'Warranty Deed',
      QC: 'Quitclaim Deed',
      SWD: 'Special Warranty Deed',
      PRD: 'Personal Representative Deed',
      CWD: 'Correction Deed',
      CQC: 'Correction Deed',
      BSD: 'Bargain and Sale Deed',
      QT: 'Quiet Title Deed',
    }[clean(t.deedtype).replace(/J$/, '')];
    if (number || kind) {
      const deed = {};
      if (number) deed.instrument_number = number;
      if (kind) deed.deed_type = kind;
      await save('deed', 'deed_' + i, deed, 'sales', ...(parties.length ? [receipt] : []));
      await link('sales_history_has_deed', key, 'deed_' + i);
    }
    const names = new Set();
    for (const [j, p] of parties.entries()) {
      if (!['0', '1'].includes(p.PARTYTYPE) || names.has(p.FULLNAME)) continue;
      names.add(p.FULLNAME);
      const slot = 'transfer_' + i + '_' + j;
      const type = await party(p.FULLNAME, slot, receipt);
      if (type) await link('sales_history_has_' + type, key, type + '_' + slot);
    }
  }
  complete();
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
