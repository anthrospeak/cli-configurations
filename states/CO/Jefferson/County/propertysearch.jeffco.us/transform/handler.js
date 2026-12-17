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
  result.sales = await list('transfers', 'transfer');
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
  result.values = await list('values', 'value');
  const year = (v) => Number(/^(\d{4}) payable \d{4}$/.exec(v.taxYear)?.[1]);
  check(result.values.length && result.values.every((v) => year(v) > 1900), 'Invalid assessment roll');
  for (const v of result.values) v.source = 'values';
  if (card.hasHistory) {
    const history = (await api('rolls', 'propertyHistory/' + key + '/0')).propertyHistoryDetails;
    check(
      history.ain === id && history.pin === pin && history.uniquePropertyId === key,
      'Assessment history mismatch',
    );
    for (const { value: y } of history.assessmentYears) {
      check(Number.isInteger(y), 'Invalid assessment year');
      if (result.values.some((v) => year(v) === y)) continue;
      const source = 'value' + y;
      const values = await list(source, 'valueHistory', key + '/' + y);
      check(
        values.every((v) => year(v) === y),
        'Assessment year mismatch',
      );
      for (const v of values) result.values.push({ ...v, source });
    }
  }
  // Authority names and combined levies are published by roll year. An
  // unpublished levy is shown as TBD, with zeroes in the detail rows.
  result.levies = [];
  const current = (await api('levies', 'authorityMillLevy/' + key)).authorityMillLevyDetailsList;
  for (const v of result.values) {
    const y = year(v);
    let source = 'levies',
      rates = current;
    if (!current.some((x) => x.taxYearText === v.taxYear)) {
      source = 'levy' + y;
      rates = (await api(source, 'authorityMillLevyHistory/' + key + '/' + y))
        .authorityMillLevyHistoryDetailsList;
    }
    for (const rate of rates.filter((x) => x.taxYearText === v.taxYear)) {
      const districts = rate.districtTaxYearDetailsList ?? rate.districtTaxYearHistoryDetailsList;
      const authorities = districts.flatMap(
        (x) =>
          x.authorityMillLevyAuthorityDetailsList ?? x.authorityMillLevyAuthorityHistoryDetailsList,
      );
      result.levies.push({ year: y, source, mills: rate.totalMillLevy, authorities });
    }
  }
  return result;
}
// Assessor owners are surname first. Trustee grantors are given name first.
function person(value, surnameFirst) {
  const name = clean(value).toUpperCase().replace(/\./g, '');
  if (
    !/^[A-Z '-]+$/.test(name) ||
    /\b(?:LLC|LLP|AND|INC|TRUST|ESTATE|TRUSTEE|CORP|BANK|LTD|CO|HOLDINGS|PARTNERS|ET AL)\b/.test(name)
  )
    return null;
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const parts = name.split(' ');
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts.at(-1)];
  if (suffix) parts.pop();
  if (parts.length < 2 || parts.length > 4) return null;
  const last = surnameFirst ? parts.shift() : parts.pop(),
    first = parts.shift();
  if (!/^[A-Z]+(?:[-'][A-Z]+)*$/.test(last) || !/^[A-Z]+(?:[-'][A-Z]+)*$/.test(first)) return null;
  return {
    ...{
      birth_date: null,
      first_name: null,
      last_name: null,
      middle_name: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
    first_name: title(first),
    last_name: title(last),
    middle_name: parts.length ? parts.map((t) => (t.length === 2 ? t : title(t))).join(' ') : null,
    suffix_name: suffix || null,
  };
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
  await link('property_has_address', 'property', 'normalized_address');
  const location = {};
  for (const k of ['township', 'range', 'section', 'block', 'lot']) {
    const v = clean(legal[0][k]);
    location[k] = v && legal.every((r) => clean(r[k]) === v) ? v : null;
  }
  if (card.latitude > 39 && card.latitude < 41 && card.longitude < -104 && card.longitude > -107)
    Object.assign(location, { latitude: card.latitude, longitude: card.longitude });
  await emit('location', 'location', location, 'legal', 'card');
  await link('property_has_location', 'property', 'location');
  async function file(k, label) {
    const name = await emit(
      'file',
      'file_' + k,
      { name: label, original_url: capture(k).request.url },
      k,
    );
    await link('property_has_file', 'property', name);
    return name;
  }
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'index', 'card');
  await link('property_has_parcel', 'property', 'parcel');
  await file('card', 'Jefferson County assessor property record');
  if (legal.length === 1) {
    const { landSquareFeet: area, landAcres: acres } = legal[0];
    if (area > 0 || acres > 0) {
      const lot = {
        ...{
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
        },
        lot_area_sqft: area > 0 ? area : null,
        lot_size_acre: acres > 0 ? acres : undefined,
        lot_type: (area > 0 ? area > 10890 : acres > 0.25)
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      };
      await emit('lot', 'lot', lot, 'legal');
      await link('property_has_lot', 'property', 'lot');
    }
  }
  // The assessor supplies one correspondence address for the ownership group.
  let mail;
  if (
    clean(card.mailPropertyAddress) === clean(card.propertyAddress) &&
    clean(card.mailPropertyCityStateZip).replace(/-\d{4}$/, '') === clean(card.propertyCityStateZip)
  ) {
    const postal = site(card.mailPropertyAddress, card.mailPropertyCityStateZip);
    mail =
      postal.plus_four_postal_code === address.plus_four_postal_code
        ? 'normalized_address'
        : await emit('normalized_address', 'normalized_address_mail', postal, 'card');
  } else if (/^\d+ /.test(card.mailPropertyAddress || '') && card.mailPropertyCityStateZip) {
    let postal;
    try {
      postal = site(card.mailPropertyAddress, card.mailPropertyCityStateZip, null);
    } catch {
      /* Nonstandard mailing address */
    }
    if (postal) mail = await emit('normalized_address', 'normalized_address_mail', postal, 'card');
  }
  for (const [i, owner] of card.ownerList.entries()) {
    const name = clean(owner.displayName);
    const company = /\b(?:LLC|LLP|INC|CORP|TRUST|LTD|CORPORATION)\b/i.test(name);
    const type = company ? 'company' : 'person';
    const details = company ? { name, sunbiz_document_number: null } : person(name, true);
    if (!details) continue;
    const who = await emit(type, type + '_' + i, details, 'card');
    await link(type + '_has_property', who, 'property');
    if (mail) await link(type + '_has_mailing_address', who, mail);
  }
  // The assessor table includes certificates and other administrative documents.
  // A deed with zero consideration is still a transfer, not a sale for $0.
  const sales = data.sales.filter(
    (r) =>
      (/\bdeed\b/i.test(r.deedTypeDescription) &&
        !/trust deed|deed of trust|release|correction/i.test(r.deedTypeDescription)) ||
      (r.deedTypeDescription === 'Other' && r.consideration > 0),
  );
  sales.sort((a, b) => b.docDate.localeCompare(a.docDate));
  const seen = new Set();
  for (const [i, r] of sales.entries()) {
    const date = r.docDate?.split('T')[0];
    check(/^\d{4}-\d\d-\d\d$/.test(date) && !seen.has(r.docNumber), 'Invalid or duplicate transfer');
    seen.add(r.docNumber);
    const sale = { ownership_transfer_date: date };
    if (r.consideration > 0) sale.purchase_price_amount = r.consideration;
    const name = await emit('sales_history', 'sales_history_' + i, sale, 'transfers');
    await link('property_has_sales_history', 'property', name);
    if (r.docNumber && r.deedTypeDescription !== 'Other') {
      const label = r.deedTypeDescription.split(' - ')[0];
      const types = {
        'Quit Claim Deed': 'Quitclaim Deed',
        'Public Trustees Deed': "Trustee's Deed",
        'Full Covenant and Warranty Deed': 'Warranty Deed',
      };
      const known = [
        'Special Warranty Deed',
        'Warranty Deed',
        'Bargain and Sale Deed',
        'Personal Representative Deed',
        'Tax Deed',
        'Gift Deed',
      ];
      const deed = await emit(
        'deed',
        'deed_' + i,
        {
          instrument_number: r.docNumber,
          deed_type: types[label] || (known.includes(label) ? label : undefined),
        },
        'transfers',
      );
      await link('sales_history_has_deed', name, deed);
    }
  }

  const annual = new Map();
  for (const v of data.values) {
    const y = Number(v.taxYear.slice(0, 4));
    check(!annual.has(y), 'Multiple assessment totals for one year');
    annual.set(y, {
      tax: {
        ...{
          tax_year: null,
          property_building_amount: null,
          monthly_tax_amount: null,
          period_end_date: null,
          period_start_date: null,
        },
        tax_year: y,
        property_land_amount: v.landActual,
        property_building_amount: v.improvementActual,
        property_market_value_amount: v.totalActual,
        property_assessed_value_amount: v.totalAssessed,
      },
      sources: [v.source],
    });
  }
  for (const { year, source, mills, authorities } of data.levies) {
    const row = annual.get(year);
    row.sources.push(source);
    if (/^\d+(?:\.\d+)?$/.test(mills)) row.tax.millage_rate = Number(mills);
    row.authorities = authorities;
  }

  for (const [y, { tax, sources }] of annual) {
    const name = await emit('tax', 'tax_' + y, tax, ...sources);
    await link('property_has_tax', 'property', name);
    const jurisdictions = new Set();
    for (const { authorityName } of annual.get(y).authorities || []) {
      const title = clean(authorityName);
      if (!title || jurisdictions.has(title)) continue;
      jurisdictions.add(title);
      const category =
        title === 'COUNTY'
          ? 'County'
          : title === 'SCHOOL'
            ? 'School District'
            : title === address.city_name
              ? 'Municipal'
              : /FIRE/.test(title)
                ? 'Fire District'
                : /WATER/.test(title)
                  ? 'Water District'
                  : /IMPROVEMENT DIST/.test(title)
                    ? 'Improvement District'
                    : /\bDIST$/.test(title)
                      ? 'Special District'
                      : null;
      const request = data.levies.find((x) => x.year === y).source;
      const area = await emit(
        'tax_jurisdiction',
        'tax_jurisdiction_' + y + '_' + jurisdictions.size,
        { jurisdiction_name: title, jurisdiction_type: category },
        request,
      );
      await link('tax_has_tax_jurisdiction', name, area);
    }
  }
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
    await link('property_has_layout', 'property', key);
    return key;
  }
  // The schema permits only one primary structure. Unsupported multi-building
  // records must not silently attach another structure's rooms or equipment.
  if (data.buildings.length !== 1) return;
  const b = data.buildings[0];
  if (!(b.yearBuilt > 1600 && b.grossArea > 0 && b.percentComplete === 100)) return;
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
  await link('property_has_structure', 'property', 'structure');
  await link('layout_has_structure', house, 'structure');
  if (hasUtility) {
    await link('property_has_utility', 'property', 'utility');
    await link('layout_has_utility', house, 'utility');
  }
  const spaces = {
    'First Floor': 'Floor',
    'Second Floor': 'Floor',
    'Third Floor': 'Floor',
    'Attached Garage': 'Attached Garage',
    'Detached Garage': 'Detached Garage',
    'Covered Porch': 'Porch',
    'Enclosed Porch': 'Enclosed Porch',
    Carport: 'Carport',
    Deck: 'Deck',
    'Out Shed': 'Shed',
    'Open Porch': 'Open Porch',
    Patio: 'Patio',
  };
  for (const r of b.SubArea) {
    const type = spaces[r.subAreaDescription];
    if (!type || !(r.area > 0)) continue;
    const extra = data.extras.find((x) => x.description.startsWith(type) && x.sqFtUnits === r.area);
    const child = await layout(
      type,
      r.area,
      type === 'Floor',
      /Porch|Deck|Carport|Patio|Shed/.test(type),
      extra?.yearBuilt,
      'subarea0',
      ...(extra ? ['extras'] : []),
    );
    await link('layout_has_layout', house, child);
  }
  for (const part of ['finished', 'unfinished']) {
    const size = structure[part + '_basement_area'];
    if (size > 0)
      await link(
        'layout_has_layout',
        house,
        await layout('Basement', size, part === 'finished', false, null, 'subarea0', 'structuralarea0'),
      );
  }
  for (const r of b.StructuralUnit) {
    const kind = r.structuralUnitDescription.split(' (')[0];
    const space = {
      'Full Bath': 'Full Bathroom',
      '3/4 Bath': 'Three-Quarter Bathroom',
      '1/2 Bath': 'Half Bathroom / Powder Room',
      Bedroom: 'Bedroom',
    }[kind];
    if (!space) continue;
    check(Number.isInteger(r.units) && r.units >= 0 && r.units <= 100, 'Invalid room count');
    for (let i = 0; i < r.units; i++)
      await link(
        'layout_has_layout',
        house,
        await layout(space, null, true, false, null, 'structuralunit0'),
      );
  }
}
