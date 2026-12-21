// Washington County via MnGeo's opt-in open parcels, Minnesota GAC parcel standard.
const url =
  'https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_mngeo/plan_parcels_open/FeatureServer/0/query';
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
const placeholder =
  /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|TBD|UNNAMED|UNAVAILABLE|VARIOUS|MULTIPLE|UNADDRESSED|VACANT|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO VALUE|N A|NA|UNK|PENDING|TBA|BOX|LOT|TRACT)\b/;
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{13})\d{13}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: [`co_code='27163' AND county_pin='${id}'`],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  };
}
function parcel(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const feature = data.features[0],
    r = feature.attributes;
  if (
    r.co_code !== '27163' ||
    r.co_name !== 'Washington' ||
    r.state_code !== 'MN' ||
    r.state_pin !== '27163-' + r.county_pin ||
    typeof r.county_pin !== 'string' ||
    r.n_standard !== 0 ||
    r.polyptrel !== 0 ||
    !Number.isSafeInteger(r.exp_date) ||
    r.exp_date <= 0
  )
    throw Error('Conflicting or nonstandard parcel');
  if (
    ![
      'anumber',
      'st_name',
      'anumberpre',
      'anumbersuf',
      'st_pre_dir',
      'st_pos_dir',
      'st_pos_typ',
      'st_pre_typ',
      'st_pre_mod',
      'st_pre_sep',
      'st_pos_mod',
      'zip4',
      'sub_type1',
      'sub_id1',
      'sub_type2',
      'sub_id2',
      'postcomm',
      'ctu_name',
      'zip',
    ].every((k) => Object.hasOwn(r, k)) ||
    !Number.isSafeInteger(r.anumber) ||
    r.anumber <= 0 ||
    !upper(r.st_name) ||
    placeholder.test(upper(r.st_name))
  )
    throw Error('Missing property address');
  return feature;
}
function saleDate(r) {
  if (r.sale_date == null || r.sale_date === 0 || r.sale_date === -9999) return null;
  if (
    !Number.isSafeInteger(r.sale_date) ||
    r.sale_date % 86400000 !== 0 ||
    !Number.isSafeInteger(r.exp_date) ||
    r.sale_date > r.exp_date
  )
    throw Error('Invalid date of last sale');
  const date = new Date(r.sale_date).toISOString().slice(0, 10);
  if (date < '1901-01-01' || date === '1970-01-01') throw invalidSourceRecord;
  return date;
}
function checkPrice(r) {
  const date = saleDate(r);
  if (!date || r.sale_value == null || [0, -9999].includes(r.sale_value)) return null;
  if (!Number.isSafeInteger(r.sale_value) || r.sale_value < 0) throw Error('Invalid sale value');
  // A repeated amount on this date can represent shared consideration.
  return {
    where: [`co_code='27163' AND sale_date=DATE '${date}' AND sale_value=${r.sale_value}`],
    returnCountOnly: ['true'],
    f: ['json'],
  };
}
function unique(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid sale count');
  return data.count === 1;
}
const directions = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
};
function direction(value) {
  const key = upper(value);
  if (!key) return null;
  if (Object.values(directions).includes(key)) return key;
  if (!Object.hasOwn(directions, key)) throw Error('Unrecognized direction');
  return directions[key];
}
const suffixes = {
  AVENUE: 'Ave',
  STREET: 'St',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  DRIVE: 'Dr',
  ROAD: 'Rd',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  HIGHWAY: 'Hwy',
  TRAIL: 'Trl',
  PLACE: 'Pl',
  PARKWAY: 'Pkwy',
  WAY: 'Way',
  TERRACE: 'Ter',
  PATH: 'Path',
  COVE: 'Cv',
  RUN: 'Run',
  MANOR: 'Mnr',
  EXTENSION: 'Ext',
  CREST: 'Crst',
  JUNCTION: 'Jct',
  PASS: 'Pass',
  CROSSING: 'Xing',
  SQUARE: 'Sq',
  POINT: 'Pt',
  RIDGE: 'Rdg',
  LOOP: 'Loop',
  CURVE: 'Curv',
  GROVE: 'Grv',
  PARK: 'Park',
  PLAZA: 'Plz',
  WALK: 'Walk',
  BEND: 'Bnd',
  VIEW: 'Vw',
  HOLLOW: 'Holw',
  HEIGHTS: 'Hts',
  VALLEY: 'Vly',
  BEACH: 'Bch',
  LANDING: 'Ldg',
};
function suffix(v) {
  const key = upper(v);
  if (!key) return null;
  const value = suffixes[key] || Object.values(suffixes).find((x) => x.toUpperCase() === key);
  if (!value) throw Error('Unrecognized street type');
  return value;
}
function city(value) {
  const name = upper(value).replace(/\./g, '');
  if (!name) return null;
  if (!/^[A-Z][A-Z '-]+$/.test(name) || placeholder.test(name)) throw Error('Invalid community');
  return name;
}
function address(r) {
  const name = upper(r.st_name),
    unit = upper(r.sub_id1).replace(/^#\s*(?=[A-Z0-9])/, ''),
    type = upper(r.sub_type1);
  if (!unit && (/^(?:UNT|UNIT)$/.test(upper(r.lot)) || /\bUNITS?\s*#?\d/.test(upper(r.abb_legal))))
    throw invalidSourceRecord;
  if (
    [
      r.anumberpre,
      r.anumbersuf,
      r.st_pre_mod,
      r.st_pre_typ,
      r.st_pre_sep,
      r.st_pos_mod,
      r.sub_type2,
      r.sub_id2,
    ].some(clean) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^(?:NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NO STREET|NO LOCATION|N A|N\.A\.|UNKN|TBD|INVALID|TEST|NOT PROVIDED|UNDEFINED|NULL|NOT FOUND|NO NAME|NONAME)$/.test(
      name,
    ) ||
    /\b(?:APT|STE|SUITE|UNIT|AND|APARTMENT|BLDG)\b/.test(name)
  )
    throw invalidSourceRecord;
  if (
    (type && !['UNIT', 'APARTMENT', 'SUITE', 'GARAGE'].includes(type)) ||
    (type && !unit) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || placeholder.test(unit)))
  )
    throw invalidSourceRecord;
  for (const m of upper(r.abb_legal).matchAll(
    /\b(?:UNIT|APT|SUITE)(?:\s+(?:NO\.?\s*)?#?\s*|#\s*)([A-Z0-9-]+)\b/g,
  ))
    if (m[1] !== unit) throw invalidSourceRecord;
  if (unit && type === 'GARAGE') throw invalidSourceRecord;
  const zip = clean(r.zip),
    plus = clean(r.zip4);
  if ((zip && !/^5[56]\d{3}$/.test(zip)) || (plus && (!zip || !/^\d{4}$/.test(plus))))
    throw Error('Invalid postal code');
  return {
    country_code: 'US',
    county_name: r.co_name,
    state_code: r.state_code,
    city_name: city(r.postcomm),
    municipality_name: city(r.ctu_name),
    postal_code: zip || null,
    plus_four_postal_code: plus || null,
    street_number: String(r.anumber),
    street_name: name,
    street_pre_directional_text: direction(r.st_pre_dir),
    street_post_directional_text: direction(r.st_pos_dir),
    street_suffix_type: suffix(r.st_pos_typ),
    unit_identifier: unit || null,
    route_number: null,
  };
}
function property(r, location) {
  const plat = clean(r.plat_name);
  const legal =
    clean(r.abb_legal) ||
    [location.lot && 'Lot ' + location.lot, location.block && 'Block ' + location.block, plat]
      .filter(Boolean)
      .join(', ');
  const p = {
    parcel_identifier: r.county_pin,
    property_legal_description_text: legal || null,
    property_type: 'LandParcel',
  };
  if (plat) p.subdivision = plat;
  if (
    Number.isInteger(r.year_built) &&
    r.year_built > 1700 &&
    r.year_built <= new Date(r.exp_date).getUTCFullYear()
  )
    p.property_structure_built_year = r.year_built;
  if (r.emv_bldg > 0) p.build_status = 'Improved';
  if (Number.isSafeInteger(r.num_units) && r.num_units > 0) p.number_of_units = r.num_units;
  // Use descriptions, since the numeric assessment codes are county-specific.
  const dwelling = upper(r.dwell_type);
  if (/^SINGLE-FAMILY(?: \/|$)/.test(dwelling)) p.property_type = 'SingleFamily';
  if (dwelling === 'TOWNHOUSE') {
    p.property_type = 'Townhouse';
    p.structure_form = 'TownhouseRowhouse';
  }
  if (dwelling === 'CONDOMINIUM') p.property_type = 'Condominium';
  if (dwelling === 'DUPLEX') {
    p.property_type = 'Duplex';
    p.structure_form = 'Duplex';
  }
  if (
    p.property_type !== 'LandParcel' &&
    ![r.useclass2, r.useclass3, r.useclass4].some(clean) &&
    upper(r.multi_uses) === 'NO'
  )
    p.property_usage_type = 'Residential';
  return p;
}
function tax(r) {
  const amount = (v) => {
    if (v == null || v === 0 || v === -9999) return null;
    if (!Number.isSafeInteger(v) || v < 0) throw Error('Invalid tax amount');
    return v;
  };
  if (
    !Number.isInteger(r.tax_year) ||
    r.tax_year < 1901 ||
    r.tax_year > new Date(r.exp_date).getUTCFullYear() + 1
  )
    return null;
  const t = {
    tax_year: r.tax_year,
    yearly_tax_amount: amount(r.total_tax),
    property_building_amount: null,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  };
  // GAC 4.22 and 4.23 distinguish payable year from market year.
  if (r.mkt_year === r.tax_year - 1) {
    const total = amount(r.emv_total),
      land = amount(r.emv_land),
      building = amount(r.emv_bldg);
    if (
      total &&
      (land > total || building > total || (land && building && land + building !== total))
    )
      throw Error('Inconsistent estimated values');
    if (total) t.property_market_value_amount = total;
    t.property_land_amount = land;
    t.property_building_amount = building;
  }
  return t.yearly_tax_amount ||
    t.property_market_value_amount ||
    t.property_land_amount ||
    t.property_building_amount
    ? t
    : null;
}
// The statewide format allows different name orders. Require an explicit comma
// or the county's surname-first pattern with a trailing middle initial.
function owner(r) {
  const name = clean(r.owner_name);
  if (
    !name ||
    placeholder.test(upper(name)) ||
    /\b(?:TRUST|TRUSTEE|TRS|ET AL|ESTATE|C\/O|HEIRS|LIFE EST|REVOCABLE)\b/i.test(name)
  )
    return null;
  if (!/[;&/]/.test(name) && /\b(?:L\.?L\.?C|INC|CORP|LLP|LTD|LP|CORPORATION)\.?$/i.test(name))
    return ['company', { name, sunbiz_document_number: null }];
  if (
    /\b(?:CITY|BANK|STATE|COUNTY|SCHOOL|CHURCH|COMPANY|PROPERTIES|GROUP|ASSOCIATION|REALTY|HOLDINGS|HOMES|PARTNERS|INVESTMENTS|LLC|INC|CORP)\b/i.test(
      name,
    )
  )
    return null;
  const match =
    /^([A-Za-z'-]{2,}), ([A-Za-z'-]{2,})(?: ([A-Za-z])\.?)?$/.exec(name) ||
    /^([A-Za-z'-]{2,}) ([A-Za-z'-]{2,}) ([A-Za-z])\.?(?: (II|III|IV)| & [A-Za-z'-]{2,}(?: [A-Za-z]\.?)?)?$/i.exec(
      name,
    );
  if (!match) return null;
  return [
    'person',
    {
      first_name: match[2],
      last_name: match[1],
      middle_name: match[3] || null,
      prefix_name: null,
      suffix_name: upper(match[4]) || null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ];
}
function ownerAddress(r) {
  // Washington uses line 3 for the owner's city, state and ZIP.
  const street = upper(r.own_add_l1).replace(/\./g, '');
  const m = /^([1-9]\d*) (.+?)(?: (?:UNIT |APT |STE |SUITE |# *)([A-Z0-9-]+))?$/.exec(street);
  const zip = /^([A-Z .'-]+), ([A-Z]{2}) ((?!00000|99999)\d{5})(?:-?(\d{4}))?$/.exec(
    upper(r.own_add_l3),
  );
  if (
    !m ||
    !zip ||
    !'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'
      .split(' ')
      .includes(zip[2]) ||
    clean(r.own_add_l4) ||
    placeholder.test(street) ||
    clean(r.own_add_l2)
  )
    return null;
  const words = m[2].split(' ');
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const post = dir.test(words.at(-1)) ? words.pop() : null;
  const kind = words.pop();
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null;
  const name = words.join(' ');
  if (
    !kind ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BLDG|AND|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    /^0+$/.test(m[3])
  )
    return null;
  try {
    return {
      country_code: 'US',
      state_code: zip[2],
      city_name: city(zip[1]),
      postal_code: zip[3],
      plus_four_postal_code: zip[4] || null,
      street_number: m[1],
      street_name: name,
      street_pre_directional_text: pre,
      street_post_directional_text: post,
      street_suffix_type: suffix(kind),
      unit_identifier: m[3] || null,
      route_number: null,
    };
  } catch {
    return null;
  }
}
function blank(fields) {
  return Object.fromEntries(fields.split(' ').map((k) => [k, null]));
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  let sequence = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++sequence });
  async function evidence(name, expected) {
    const req = captures.find((x) => x.name === name)?.request;
    const q = req?.multiValueQueryString;
    if (
      !q ||
      !input.capture_documents[name] ||
      req.url !== url ||
      req.method !== 'GET' ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
    )
      throw Error('Unexpected ' + name + ' evidence');
    const id = 'source_http_request_' + name;
    await writeJson(id, req);
    await link('source_http_request_has_source_document', id, input.capture_documents[name]);
  }
  async function add(type, value, key = type) {
    await writeJson(key, value);
    await link(type + '_has_source_http_request', key, 'source_http_request_parcel');
  }
  const data = JSON.parse(await readCapture('parcel'));
  const { attributes: r, geometry } = parcel(data);
  await evidence('parcel', query(r.county_pin));
  const site = address(r);
  // Some Washington rows use zero in the survey columns but give the
  // section, township and range explicitly at the start of the legal text.
  const survey = /^SECTION (\d+) TOWNSHIP (\d+) RANGE (\d+)\b/.exec(upper(r.abb_legal));
  function part(value, index) {
    if (value > 0 && survey && value !== Number(survey[index]))
      throw Error('Conflicting survey location');
    return value > 0 ? String(value) : survey?.[index] || null;
  }
  const range = part(r.range, 3);
  const location = {
    lot: /^(?:UNT|UNIT)$/.test(upper(r.lot)) ? null : clean(r.lot) || null,
    block: clean(r.block) || null,
    section: part(r.section, 1),
    township: part(r.township, 2),
    range: range && range + (r.range_dir === 0 ? 'W' : r.range_dir === 1 ? 'E' : ''),
  };
  const p = property(r, location);
  await add('property', p);
  await add('normalized_address', site);
  await link('property_has_address', 'property', 'normalized_address');
  await add('location', location);
  await link('property_has_location', 'property', 'location');
  const params = Object.entries(query(r.county_pin)).map(
    ([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
  );
  await add('file', {
    name: 'MnGeo Washington parcel ' + r.county_pin + '.json',
    original_url: url + '?' + params.join('&'),
  });
  await link('property_has_file', 'property', 'file');
  const priceQuery = checkPrice(r);
  if (captures.length !== (priceQuery ? 2 : 1)) throw invalidSourceRecord;
  const date = saleDate(r);
  if (date) {
    const sale = { ownership_transfer_date: date };
    if (priceQuery) {
      await evidence('consideration', priceQuery);
      if (unique(JSON.parse(await readCapture('consideration'))))
        sale.purchase_price_amount = r.sale_value;
    }
    await add('sales_history', sale);
    await link('property_has_sales_history', 'property', 'sales_history');
    if (priceQuery)
      await link(
        'sales_history_has_source_http_request',
        'sales_history',
        'source_http_request_consideration',
      );
  }
  const bill = tax(r);
  if (bill) {
    await add('tax', bill);
    await link('property_has_tax', 'property', 'tax');
  }
  await add('parcel', { parcel_identifier: r.county_pin });
  await link('property_has_parcel', 'property', 'parcel');
  if (data.spatialReference?.wkid !== 4326 || !geometry?.rings?.length)
    throw invalidSourceRecord;
  if (geometry.rings.length === 1) {
    const ring = geometry.rings[0];
    if (
      ring.length < 4 ||
      ring[0].join() !== ring.at(-1).join() ||
      ring.some(([x, y]) => !(x > -95 && x < -92 && y > 44 && y < 46))
    )
      throw invalidSourceRecord;
    await add('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    });
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  const acres = r.acres_deed > 0 ? r.acres_deed : r.acres_poly;
  if (Number.isFinite(acres) && acres > 0) {
    await add('lot', {
      ...blank(
        'lot_length_feet lot_width_feet landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
      ),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
    });
    await link('property_has_lot', 'property', 'lot');
  }
  const current = owner(r);
  if (current) {
    const [kind, value] = current;
    await add(kind, value);
    await link(kind + '_has_property', kind, 'property');
    const mailing = ownerAddress(r);
    if (mailing) {
      await add('normalized_address', mailing, 'normalized_address_owner');
      await link(kind + '_has_mailing_address', kind, 'normalized_address_owner');
    }
  }
  const style = upper(r.home_style);
  const stories = /^([1-4])(?: (1\/2))? STORY\b/.exec(style);
  if (stories) {
    const number_of_stories = Number(stories[1]) + (stories[2] ? 0.5 : 0);
    const structure = {
      ...blank(
        'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
      ),
      number_of_stories,
    };

    await add('structure', structure);
    await link('property_has_structure', 'property', 'structure');
  }
  const heat = upper(r.heating);
  const system = {
    'FA GAS': 'GasFurnace',
    'FA ELECTRIC': 'ElectricFurnace',
    'HEAT PUMP': 'HeatPump',
    'ELECTRIC BASEBOARD': 'Baseboard',
    'BASEBOARD, HOT WATER': 'Baseboard',
  }[heat];
  if (system || heat === 'GEOTHERMAL') {
    const utility = {
      ...blank(
        'cooling_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
      ),
      heating_system_type: system || null,
    };
    if (heat === 'ELECTRIC BASEBOARD' || heat === 'FA ELECTRIC')
      utility.heating_fuel_type = 'Electric';
    if (heat === 'GEOTHERMAL') utility.heating_fuel_type = 'Geothermal';
    await add('utility', utility);
    await link('property_has_utility', 'property', 'utility');
  }
  // The only reported area here is explicitly finished. Keep it at
  // aggregate living-area level on single-unit residential records only.
  if (
    p.number_of_units === 1 &&
    p.property_usage_type === 'Residential' &&
    Number.isSafeInteger(r.fin_sq_ft) &&
    r.fin_sq_ft > 0
  ) {
    await add('layout', {
      ...blank(
        'flooring_material_type has_windows window_design_type window_material_type window_treatment_type furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues pool_condition pool_surface_type pool_water_quality',
      ),
      space_type: 'Living Area',
      space_type_index: '1',
      size_square_feet: r.fin_sq_ft,
      is_finished: true,
      is_exterior: false,
    });
    await link('property_has_layout', 'property', 'layout');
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
