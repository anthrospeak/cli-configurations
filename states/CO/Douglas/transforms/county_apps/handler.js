function clean(v) {
  return String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}
function present(v) {
  return (
    typeof v === 'string' &&
    !!clean(v) &&
    !/\b(?:UNASSIGNED|UNAVAILABLE|UNKNOWN|UNK|NO NAME|NOT APPLICABLE|UNDEFINED|UNDEVELOPED|NOT PROVIDED|TBD|UNDETERMINED|NONE|NULL|N\/?A|PENDING|VACANT|NOT ASSIGNED|NO ADDRESS|NOT AVAILABLE|NO SITUS|UNNAMED|PO BOX|PLACEHOLDER|REDACTED|WITHHELD)\b/.test(
      clean(v),
    )
  );
}
function normalized({ number, pre, name, suffix, post, unit, city, zip }) {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !present(name) ||
    /\b(?:APT|UNIT|SUITE|STE|BLDG|P O BOX)\b/.test(name) ||
    !/[A-Z]/.test(name) ||
    !present(city) ||
    !/^[A-Z '-]+$/.test(city) ||
    typeof zip !== 'string' ||
    !/^8[01]\d{3}(?:\d{4})?$/.test(zip) ||
    (unit && (!present(unit) || !/^(?!0+$)[A-Z0-9-]+$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    county_name: 'Douglas',
    country_code: 'US',
    state_code: 'CO',
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.length === 9 && !zip.endsWith('0000') ? zip.slice(5) : null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
  };
}
const endpoint = 'https://apps.douglas.co.us/assessor/account-query';
const base = 'https://apps.douglas.co.us/realware/DATA/';
const validId = (id) => typeof id === 'string' && /^(?!0{12})\d{12}$/.test(id);
function account(data, id) {
  const hit = data.hits?.hits?.[0],
    a = hit?._source;
  if (
    !validId(id) ||
    data.error ||
    data.timed_out !== false ||
    data._shards?.failed !== 0 ||
    data.hits?.total !== 1 ||
    data.hits?.hits?.length !== 1 ||
    a?.state_parcel_number !== id ||
    !/^R\d+$/.test(a.account_number) ||
    a.account_number !== hit._id ||
    a.account_status !== 'Active' ||
    a.land_survey?.county !== 'Douglas' ||
    a.land_survey.state !== 'Colorado'
  )
    throw invalidSourceRecord;
  return a;
}
function detailURL(a) {
  const years = a.value_history.map((x) => x.tax_year);
  if (
    !years.length ||
    years.some((y) => !Number.isInteger(y) || y < 1900 || y > 2100) ||
    new Set(years).size !== years.length
  )
    throw invalidSourceRecord;
  return base + Math.max(...years) + '/detail/' + a.account_number + '.json';
}
function checkCard(c, a) {
  const s = c.addresses?.[0],
    p = a.primary_address;
  if (
    c.isPrivate !== false ||
    c.stateParcelNumber !== a.state_parcel_number ||
    c.accountNumber !== a.account_number ||
    c.accountType !== a.account_type ||
    c.taxDistrictNumber !== a.tax_district_number ||
    clean(c.legalDescription) !== clean(a.legal_description) ||
    c.addresses?.length !== 1 ||
    s?.isPrimary !== true ||
    !p ||
    clean(s.city) !== clean(p.city) ||
    clean(s.street) !== clean(p.street_address) ||
    typeof s.zipCode !== 'string' ||
    s.zipCode.slice(0, 5) !== p.zip_code ||
    (s.state && !['CO', 'COLORADO'].includes(clean(s.state))) ||
    s.street2 ||
    (s.unit && clean(s.unit) !== clean(p.unit_number)) ||
    (s.unitNumber && clean(s.unitNumber) !== clean(p.unit_number)) ||
    (c.subdivision?.name && clean(c.subdivision.name) !== clean(a.subdivision?.name))
  )
    throw invalidSourceRecord;
  const parts = {
    number: clean(p.address_number),
    pre: clean(p.pre_direction_code),
    name: clean(p.street_name),
    suffix: clean(p.street_type),
    post: clean(p.post_direction_code),
    unit: clean(p.unit_number),
    city: clean(p.city),
    zip: s.zipCode,
  };
  const line = [parts.number, parts.pre, parts.name, parts.suffix, parts.post]
    .filter(Boolean)
    .join(' ');
  const full = clean(s.street);
  if (
    parts.unit
      ? !(
          full.startsWith(line + ' ') &&
          full.slice(line.length + 1).replace(/^(?:(?:UNIT|APT|SUITE|STE) |# ?)/, '') === parts.unit
        )
      : line !== full
  )
    throw invalidSourceRecord;
  return normalized(parts);
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const json = async (name) => JSON.parse(await readCapture(name));
  let seq = 0;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + ++seq });
  const save = async (type, name, value, source) => {
    await writeJson(name, value);
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source);
  };
  for (const { name, request } of captures) {
    const source = 'source_http_request_' + name.replace(/-/g, '_');
    await writeJson(source, request);
    const doc = input.capture_documents?.[name];
    if (doc) await link('source_http_request_has_source_document', source, doc);
  }
  if (captures.length !== 2) throw invalidSourceRecord;
  const request = captures.find((x) => x.name === 'account')?.request;
  const id = request?.json?.query?.term?.state_parcel_number;
  const a = account(await json('account'), id);
  const url = detailURL(a);
  const detail = captures.find((x) => x.name === 'card')?.request;
  if (
    request.method !== 'POST' ||
    request.url !== endpoint ||
    Object.keys(request.json).sort().join() !== 'query,size' ||
    Object.keys(request.json.query).join() !== 'term' ||
    request.json.size !== 2 ||
    Object.keys(request.json.query.term).length !== 1 ||
    detail?.method !== 'GET' ||
    detail.url !== url ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier, input.parcel_id].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  const c = await json('card');
  const address = checkCard(c, a);
  await save('normalized_address', 'normalized_address', address, 'account');
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request_card',
  );
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(c.legalDescription) || null,
  };
  if (c.subdivision?.name) property.subdivision = c.subdivision.name;
  if (c.zoningCode) property.zoning = c.zoningCode;
  if (c.accountType === 'Residential') property.property_usage_type = 'Residential';
  const b = c.buildings?.length === 1 ? c.buildings[0] : null;
  const style = b?.styles?.length === 1 ? b.styles[0] : null;
  if (c.buildings?.length) property.build_status = 'Improved';
  if (style) {
    if (/^[12]\d{3}$/.test(style.builtYear))
      property.property_structure_built_year = Number(style.builtYear);
    if (Number.isInteger(style.totalUnitCount) && style.totalUnitCount > 0)
      property.number_of_units = style.totalUnitCount;
    if (/^Townhouse/.test(style.styleCodeDescription))
      property.structure_form = 'TownhouseRowhouse';
  }
  await save('property', 'property', property, 'card');
  await link('property_has_address', 'property', 'normalized_address');
  const lot = clean(c.legalDescription).match(/^LOT #?([\w-]+)/)?.[1];
  const block = clean(c.legalDescription).match(/\bBL(?:OC)?K ([\w-]+)/)?.[1];
  const code = (x) =>
    clean(x)
      .replace(/[^A-Z0-9]/g, '')
      .replace(/^0+(?=\d)/, '');
  const platted = a.subdivision;
  const indexedBlock = clean(platted?.block).replace(/^0+$/, '');
  const indexedLot = clean(platted?.lot).replace(/^0+$/, '');
  if (
    (lot && indexedLot && code(lot) !== code(indexedLot)) ||
    (block && indexedBlock && code(block) !== code(indexedBlock)) ||
    ['township', 'section', 'range'].some((k) => code(c[k]) !== code(a.land_survey[k]))
  )
    throw invalidSourceRecord;
  const coords = a.geo_location?.split(',').map(Number);
  if (coords && (coords.length !== 2 || coords[0] !== c.latitude || coords[1] !== c.longitude))
    throw invalidSourceRecord;
  await save(
    'location',
    'location',
    {
      latitude: c.latitude,
      longitude: c.longitude,
      lot: lot || indexedLot || null,
      block: block || indexedBlock || null,
      township: c.township || null,
      range: c.range || null,
      section: c.section || null,
    },
    'card',
  );
  await link('location_has_source_http_request', 'location', 'source_http_request_account');
  await link('property_has_location', 'property', 'location');
  const owner = c.owners.filter((x) => x.isPrimary);
  if (
    a.primary_owner &&
    (owner.length !== 1 || clean(a.primary_owner.name) !== clean(owner[0].name))
  )
    throw Error('Primary owner conflict');
  if (c.landSegments?.length === 1 && c.landSegments[0].acres !== a.net_acres_sum)
    throw Error('Inconsistent lot acreage');
  const building = b ? a.buildings.find((x) => x.building_number === b.buildingNumber) : null;
  if (
    b &&
    (!building ||
      building.property_type !== b.propertyType ||
      building.above_grade_square_feet !== b.squareFeet ||
      building.unit_type !== b.unitType)
  )
    throw Error('Building conflict');
  if (style) {
    const ref = building.styles?.[0];
    if (
      building.styles?.length !== 1 ||
      Number(style.builtYear) !== ref.year_built ||
      style.numberOfStories !== ref.number_of_stories ||
      style.bedroomCount !== ref.bedroom_count ||
      style.roofMaterialType !== ref.roof_material_type ||
      style.roofConstructionType !== ref.roof_construction_type ||
      style.interiorFinishType !== ref.interior_finish_type ||
      style.heatType !== ref.heat_type
    )
      throw Error('Building style conflict');
  }
  function street(v) {
    const short = {
      CIRCLE: 'CIR',
      LANE: 'LN',
      POINT: 'PT',
      ROAD: 'RD',
      STREET: 'ST',
      AVENUE: 'AVE',
      DRIVE: 'DR',
      COURT: 'CT',
      PLACE: 'PL',
      PARKWAY: 'PKWY',
      BOULEVARD: 'BLVD',
      TRAIL: 'TRL',
      TERRACE: 'TER',
    };
    return clean(v)
      .replace(/[.,]/g, '')
      .replace(/\b[A-Z]+$/, (s) => short[s] || s);
  }
  await save('parcel', 'parcel', { parcel_identifier: id }, 'account');
  await link('property_has_parcel', 'property', 'parcel');
  const acres = c.landSegments?.length === 1 ? c.landSegments[0].acres : a.net_acres_sum;
  if (acres > 0) {
    await save(
      'lot',
      'lot',
      {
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
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560),
      },
      c.landSegments?.length === 1 ? 'card' : 'account',
    );
    await link('property_has_lot', 'property', 'lot');
  }
  const parties = new Map();
  function splitParties(value) {
    const text = clean(value);
    if (!text || /\b(?:ESTATE OF|TRUSTEE|TRUST|AKA|FKA|ET UX|ET VIR)\b/.test(text)) return [];
    if (/\b(?:LLC|INC|CORP|CORPORATION|LP|LLP|HOMES|COMPANY|CO|BANK|ASSOCIATION|LTD)\b/.test(text))
      return [{ type: 'company', body: { name: text, sunbiz_document_number: null } }];
    // Older ET AL entries are indexed surname first. Never expand an
    // ambiguous shortened joint name or assign an estate to a person.
    const reversed = / ET AL$/.test(text);
    const parts = reversed ? text.replace(/ ET AL$/, '').split(' ET AL ') : text.split(' & ');
    const title = (x) => x.toLowerCase().replace(/(^|[-' ])[a-z]/g, (v) => v.toUpperCase());
    const rows = [];
    for (const item of parts) {
      if (
        !/^[A-Z]+(?:[-'][A-Z]+)*(?: [A-Z'-]+){1,3}$/.test(item) ||
        /\b(?:JR|SR|II|III|IV|FAMILY|AND|ET|AL)\b/.test(item)
      )
        continue;
      const words = item.split(' ');
      const last = reversed ? words.shift() : words.pop();
      const first = words.shift();
      if (first.length === 1 || last.length === 1) continue;
      rows.push({
        type: 'person',
        body: {
          birth_date: null,
          prefix_name: null,
          suffix_name: null,
          us_citizenship_status: null,
          veteran_status: null,
          first_name: title(first),
          last_name: title(last),
          middle_name: words.length ? title(words.join(' ')) : null,
        },
      });
    }
    return rows;
  }
  async function party(row) {
    const key = JSON.stringify(row.body);
    if (!parties.has(key)) {
      const name = row.type + '_' + (parties.size + 1);
      await save(row.type, name, row.body, 'card');
      parties.set(key, name);
    }
    return parties.get(key);
  }
  function mail(m) {
    if (!m || m.street2 || m.state !== 'CO' || !/^\d{5}(?:\d{4})?$/.test(m.zipCode) || !m.city)
      return null;
    const parts = street(m.street).match(
      /^(\d+) (?:([NSEW]|[NS][EW]) )?([A-Z0-9 '-]+) (AVE|DR|LN|PL|CT|WAY|ST|CIR|PT|TRL|RD|BLVD|PKWY|TER)$/,
    );
    if (!parts) return null;
    if (!present(parts[3]) || !present(m.city) || !/^8/.test(m.zipCode) || !Number(parts[1]))
      return null;
    return normalized({
      number: parts[1],
      pre: parts[2],
      name: parts[3],
      suffix: parts[4],
      city: clean(m.city),
      zip: m.zipCode,
    });
  }
  for (const [index, owner] of c.owners.entries()) {
    const people = splitParties(owner.name);
    const m = mail(owner.mailingAddress);
    const dest = 'normalized_address_mail_' + index;
    if (people.length && m) {
      if (
        street(owner.mailingAddress.street) !== street(a.primary_address.street_address) ||
        address.city_name !== m.city_name ||
        m.postal_code !== address.postal_code
      )
        delete m.county_name;
      await save('normalized_address', dest, m, 'card');
    }
    for (const row of people) {
      const name = await party(row);
      await link(row.type + '_has_property', name, 'property');
      if (m) await link(row.type + '_has_mailing_address', name, dest);
    }
  }
  // Property has a single structure edge. Do not merge buildings or
  // treat one style of a mixed building as the whole structure.
  if (b && style && ['Residential', 'Townhouse'].includes(b.propertyType)) {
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
    structure.number_of_buildings = 1;
    // An end townhouse abuts one other unit in its row.
    if (b.propertyType === 'Townhouse' && b.unitType === 'End')
      structure.attachment_type = 'SemiDetached';
    if (style.numberOfStories > 0) structure.number_of_stories = style.numberOfStories;
    if (style.interiorFinishType === 'Drywall')
      structure.interior_wall_surface_material_primary = 'Drywall';
    if (['Gable', 'Hip', 'Flat', 'Mansard', 'Gambrel', 'Shed'].includes(style.roofConstructionType))
      structure.roof_design_type = style.roofConstructionType;
    if (style.roofMaterialType === 'Composition Shingle')
      structure.roof_material_type = 'Composition';
    if (style.roofMaterialType === 'Concrete Tile') {
      structure.roof_covering_material = 'Concrete Tile';
      structure.roof_material_type = 'Tile';
    }
    const basement = b.details.filter((d) => d.type === 'Basement');
    const total = (re) =>
      basement.filter((d) => re.test(d.subtype)).reduce((n, d) => n + d.unitCount, 0);
    const area = total(/Bsmnt/i);
    const finished = total(/^Finished$/i);
    if (
      area !== building.basement.square_feet ||
      finished !== building.basement.finished_square_feet ||
      finished > area
    )
      throw invalidSourceRecord;
    if (area > 0) {
      structure.finished_basement_area = finished;
      structure.unfinished_basement_area = area - finished;
      if (basement.some((d) => d.subtype === 'Walkout'))
        structure.foundation_type = 'Basement with Walkout';
    }
    await save('structure', 'structure', structure, 'card');
    await link('property_has_structure', 'property', 'structure');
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
    // The card labels even 'Central Air to Air' under heating only.
    if (['Central Air to Air', 'Forced Air'].includes(style.heatType))
      utility.heating_system_type = 'Central';
    if (b.details.some((d) => d.type === 'Add On' && /Solar Panel System/i.test(d.subtype)))
      utility.solar_panel_present = true;
    if (Object.values(utility).some(Boolean)) {
      await save('utility', 'utility', utility, 'card');
      await link('property_has_utility', 'property', 'utility');
    }
    const indices = new Map();
    let count = 0;
    async function space(type, size, isFinished, exterior = false, built = null) {
      const key = 'layout_' + ++count;
      const index = (indices.get(type) || 0) + 1;
      indices.set(type, index);
      const record = {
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
        building_number: b.buildingNumber,
        space_type: type,
        space_type_index: String(index),
        size_square_feet: size,
        is_exterior: exterior,
        is_finished: isFinished,
      };
      if (built > 0) record.built_year = Number(built);
      await save('layout', key, record, 'card');
      await link('property_has_layout', 'property', key);
      await link('layout_has_structure', key, 'structure');
    }
    if (b.squareFeet > 0)
      await space('Living Area', b.squareFeet, true, false, property.property_structure_built_year);
    if (Number.isInteger(style.bedroomCount) && style.bedroomCount <= 100)
      for (let i = 0; i < style.bedroomCount; i++) await space('Bedroom', null, true);
    // Bathroom count and "Bath N" fixture codes do not distinguish tubs
    // from showers. No generic bathroom type exists in the layout schema.
    if (area > 0) await space('Basement', area, area === finished);
    for (const d of b.details) {
      if (!(d.unitCount > 0)) continue;
      if (d.type === 'Garage') {
        const garage = {
          'Built In': 'Attached Garage',
          Attached: 'Attached Garage',
          Detached: 'Detached Garage',
        }[d.subtype];
        if (garage) await space(garage, d.unitCount, false, false, d.builtYear);
      }
      if (d.type === 'Porch')
        await space(
          /Deck/i.test(d.subtype) ? 'Deck' : d.subtype === 'Open Slab' ? 'Open Porch' : 'Porch',
          d.unitCount,
          false,
          true,
          d.builtYear,
        );
    }
  }
  // Assessor search carries an explicit multi-parcel flag and also indexes non-transfers.
  const transfers = a.sales.filter((s) => s.non_sale === false);
  if (transfers.length !== c.sales.length || a.sales.some((s) => typeof s.non_sale !== 'boolean'))
    throw invalidSourceRecord;
  const sales = [...c.sales].sort(
    (x, y) =>
      y.date.localeCompare(x.date) ||
      String(y.recordingNumber).localeCompare(String(x.recordingNumber)),
  );
  const seen = new Set();
  for (const [i, s] of sales.entries()) {
    const key = 'sales_history_' + i;
    const day = s.date.slice(0, 10);
    const matches = transfers.filter((x) => x.recording_number === s.recordingNumber);
    const r = matches[0];
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      new Date(day).toISOString().slice(0, 10) !== day ||
      typeof s.recordingNumber !== 'string' ||
      !s.recordingNumber.trim() ||
      seen.has(s.recordingNumber) ||
      matches.length !== 1 ||
      r.sale_date !== day ||
      r.sale_price !== s.price ||
      clean(r.deed_type) !== clean(s.deedType) ||
      clean(r.grantee) !== clean(s.grantee) ||
      clean(r.grantor) !== clean(s.grantor) ||
      clean(r.book) !== clean(s.book) ||
      clean(r.page) !== clean(s.page)
    )
      throw invalidSourceRecord;
    seen.add(s.recordingNumber);
    const sale = { ownership_transfer_date: day };
    if (r.multi_parcel === false && Number.isFinite(s.price) && s.price >= 0)
      sale.purchase_price_amount = s.price;
    await save('sales_history', key, sale, 'card');
    await link('sales_history_has_source_http_request', key, 'source_http_request_account');
    await link('property_has_sales_history', 'property', key);
    const deed = {};
    if (s.recordingNumber) deed.instrument_number = s.recordingNumber;
    if (s.book) deed.book = s.book.trim();
    if (s.page) deed.page = s.page.trim();
    const kind = String(s.deedType).replace(/ (?:Common|Joint)$/, '');
    const type = {
      'Warranty Deed': 'Warranty Deed',
      'Special Warranty Deed': 'Special Warranty Deed',
      'Quit Claim': 'Quitclaim Deed',
      'Grant Deed': 'Grant Deed',
      'Bargain & Sale': 'Bargain and Sale Deed',
      "Personal Representative's": 'Personal Representative Deed',
      "Public Trustee's Deed": "Trustee's Deed",
      "Trustee's Deed": "Trustee's Deed",
      "Sheriff's Deed": "Sheriff's Deed",
      'Correction Deed': 'Correction Deed',
      'Deed in Lieu of Foreclosure': 'Deed in Lieu of Foreclosure',
    }[kind];
    if (type) deed.deed_type = type;
    if (Object.keys(deed).length) {
      await save('deed', 'deed_' + i, deed, 'card');
      await link('sales_history_has_deed', key, 'deed_' + i);
    }
    const participants = new Set();
    for (const row of [...splitParties(s.grantor), ...splitParties(s.grantee)]) {
      const name = await party(row);
      if (!participants.has(name)) await link('sales_history_has_' + row.type, key, name);
      participants.add(name);
    }
  }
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
