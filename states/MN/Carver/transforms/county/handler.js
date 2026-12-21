// MnGeo opt-in parcels. Exclude owner and taxpayer details and unallocated sale amounts.
const url =
  'https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_mngeo/plan_parcels_open/FeatureServer/0/query';
const fields = [
  'county_pin,state_pin,co_code,co_name,state_code,n_standard,polyptrel,exp_date',
  'anumberpre,anumber,anumbersuf,st_pre_mod,st_pre_dir,st_pre_typ,st_pre_sep,st_name,st_pos_typ,st_pos_dir,st_pos_mod',
  'sub_type1,sub_id1,sub_type2,sub_id2,postcomm,ctu_name,zip,zip4',
  'abb_legal,lot,block,plat_name,section,township,range,range_dir,acres_deed,acres_poly',
  'year_built,num_units,home_style,fin_sq_ft,useclass1,useclass2,useclass3,useclass4,multi_uses',
  'tax_year,mkt_year,total_tax,emv_total,emv_land,emv_bldg,homestead,wshd_dst,sale_date',
]
  .join(',')
  .split(',');
const validPin = (id) => typeof id === 'string' && /^(?!0{9})[0-9]{9}$/.test(id);
function query(id) {
  return {
    where: ["co_code='27019' AND county_pin='" + id + "'"],
    outFields: [fields.join(',')],
    returnGeometry: ['true'],
    outSR: ['4326'],
    resultRecordCount: ['2'],
    f: ['json'],
  };
}
function exact(data, id) {
  const r = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    r?.county_pin === id &&
    r.state_pin === '27019-' + id &&
    r.co_code === '27019' &&
    r.co_name === 'Carver' &&
    r.state_code === 'MN' &&
    fields.every((k) => Object.hasOwn(r, k)) &&
    Object.keys(r).length === fields.length
  );
}

const invalid = Symbol('invalid');
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
const placeholder =
  /\b(?:REDACTED|TEST|MISSING|UNDEFINED|NOT PROVIDED|NO LOCATION|NO NAME|UNKNOWN|NONE|NULL|UNASSIGNED|TBD|UNNAMED|UNAVAILABLE|VARIOUS|MULTIPLE|UNADDRESSED|VACANT|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO VALUE|N A|NA|UNK|PENDING|TBA|BOX|LOT|TRACT)\b/;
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
  if (!Object.hasOwn(directions, key)) throw invalid;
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
  LANDING: 'Lndg',
};
function suffix(v) {
  const key = upper(v);
  if (!key) return null;
  const value = suffixes[key] || Object.values(suffixes).find((x) => x.toUpperCase() === key);
  if (!value) throw invalid;
  return value;
}
function city(value) {
  const name = upper(value).replace(/\./g, '');
  if (!name) return null;
  if (!/^[A-Z][A-Z '-]+$/.test(name) || placeholder.test(name)) throw invalid;
  return name;
}
function address(r) {
  const name = upper(r.st_name),
    unit = upper(r.sub_id1),
    type = upper(r.sub_type1);
  if (
    !Number.isSafeInteger(r.anumber) ||
    r.anumber <= 0 ||
    /^9{5,}$/.test(String(r.anumber)) ||
    placeholder.test(name) ||
    typeof r.st_name !== 'string' ||
    typeof r.postcomm !== 'string' ||
    typeof r.zip !== 'string' ||
    !upper(r.postcomm) ||
    !clean(r.zip) ||
    (r.sub_id1 != null && typeof r.sub_id1 !== 'string')
  )
    throw invalid;
  if (!unit && /^(?:UNT|UNIT)$/.test(upper(r.lot))) throw invalid;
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
    /^(?:NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NO STREET|NO LOCATION|N A|N\.A\.|UNKN|TBD|UNDEFINED|NULL|NOT FOUND|NO NAME|NONAME)$/.test(
      name,
    ) ||
    /\b(?:APT|STE|SUITE|UNIT|AND|APARTMENT|BLDG|N|E|W|S|NE|NW|SE|SW)\b/.test(name)
  )
    throw invalid;
  if (
    (type && !['UNIT', 'APARTMENT', 'SUITE', 'GARAGE'].includes(type)) ||
    (type && !unit) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || placeholder.test(unit)))
  )
    throw invalid;
  for (const m of upper(r.abb_legal).matchAll(
    /\b(?:UNIT|APT|SUITE)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/g,
  ))
    if (m[1] !== unit) throw invalid;
  if (unit && type === 'GARAGE') throw invalid;
  const zip = clean(r.zip),
    plus = clean(r.zip4);
  if ((zip && !/^5[56]\d{3}$/.test(zip)) || (plus && (!zip || !/^\d{4}$/.test(plus))))
    throw invalid;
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

function property(r) {
  const p = {
    parcel_identifier: r.county_pin,
    property_type: 'LandParcel',
    property_legal_description_text: clean(r.abb_legal) || null,
  };
  if (clean(r.plat_name)) p.subdivision = clean(r.plat_name);
  if (r.year_built && r.year_built !== -9999) {
    if (
      !Number.isInteger(r.year_built) ||
      r.year_built < 1700 ||
      r.year_built > new Date(r.exp_date).getUTCFullYear()
    )
      throw invalid;
    p.property_structure_built_year = r.year_built;
  }
  if (Number.isSafeInteger(r.emv_bldg) && r.emv_bldg > 0) p.build_status = 'Improved';
  if (Number.isSafeInteger(r.num_units) && r.num_units > 0) p.number_of_units = r.num_units;
  const uses = [r.useclass1, r.useclass2, r.useclass3, r.useclass4].map(upper).filter(Boolean);
  if (new Set(uses).size === 1 && upper(r.multi_uses) !== 'YES') {
    if (/\bRESIDENTIAL SINGLE UNIT$/.test(uses[0])) p.property_usage_type = 'Residential';
    if (/\bAGRICULTURAL$/.test(uses[0])) p.property_usage_type = 'Agricultural';
    if (/\bCOMMERCIAL$/.test(uses[0])) p.property_usage_type = 'Commercial';
    if (/\bINDUSTRIAL$/.test(uses[0])) p.property_usage_type = 'Industrial';
  }
  return p;
}

// GAC 4.47 reports the latest sale. 4.48 can describe a different qualified sale.
function saleDate(r) {
  if (r.sale_date == null || r.sale_date === 0 || r.sale_date === -9999) return null;
  if (
    !Number.isSafeInteger(r.sale_date) ||
    r.sale_date % 86400000 !== 0 ||
    r.sale_date > r.exp_date ||
    r.sale_date < Date.UTC(1901, 0, 1)
  )
    throw invalid;
  return new Date(r.sale_date).toISOString().slice(0, 10);
}

// GAC 4.19–4.25: zero means no value. Export date cannot establish a roll year.
function tax(r) {
  function value(n) {
    if (n == null || n === 0 || n === -9999) return null;
    if (!Number.isSafeInteger(n) || n < 0) throw invalid;
    return n;
  }
  const year = value(r.tax_year),
    market = value(r.mkt_year);
  if ([year, market].some((y) => y && (y < 1900 || y > new Date(r.exp_date).getUTCFullYear() + 1)))
    throw invalid;
  const bill = {
    tax_year: year,
    yearly_tax_amount: value(r.total_tax),
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  // Keep undated snapshot values together, but never assign an unmatched valuation to a payable year.
  if ((!year && !market) || (year && market === year - 1)) {
    const land = value(r.emv_land),
      building = value(r.emv_bldg),
      total = value(r.emv_total);
    if (
      total &&
      ((land && building && land + building !== total) || land > total || building > total)
    )
      throw invalid;
    bill.property_market_value_amount = total;
    bill.property_land_amount = land;
    bill.property_building_amount = building;
  }
  return bill.yearly_tax_amount ||
    bill.property_market_value_amount ||
    bill.property_land_amount ||
    bill.property_building_amount
    ? bill
    : null;
}
function blank(fields) {
  return Object.fromEntries(fields.split(' ').map((k) => [k, null]));
}

export async function handler({
  input,
  readCapture,
  map,
  retry,
  writeJson,
  writeRelationship,
  block,
  reject,
  skip,
}) {
  const archive = input?.captures;
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_CAPTURE_FORMAT');
  const [capture] = archive.captures;
  const req = capture?.request,
    doc = input.capture_documents?.parcel;
  if (
    archive.captures.length !== 1 ||
    capture?.name !== 'parcel' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    !req.multiValueQueryString
  )
    return reject('INVALID_PARCEL_CAPTURE');
  if (!doc) return block('EMBED_CAPTURES_REQUIRED');
  const raw = await readCapture('parcel');
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return reject('INVALID_PARCEL_JSON');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return retry('MNGEO_UNAVAILABLE');
  const id = data?.features?.[0]?.attributes?.county_pin;
  if (
    !validPin(id) ||
    !exact(data, id) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id)
  )
    return reject('PARCEL_MISMATCH');
  const expected = query(id),
    q = req.multiValueQueryString;
  if (
    Object.keys(expected).length !== Object.keys(q).length ||
    Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(q[k]))
  )
    return reject('REQUEST_MISMATCH');
  const r = data.features[0].attributes;
  if (
    r.n_standard !== 0 ||
    ![0, 1].includes(r.polyptrel) ||
    !Number.isSafeInteger(r.exp_date) ||
    r.exp_date <= 0 ||
    r.exp_date > 8640000000000000
  )
    return reject('INVALID_PARCEL_STATUS');
  if ((r.anumber === null || r.anumber === 0) && !clean(r.st_name) && !clean(r.sub_id1))
    return skip('NO_REPORTED_SITUS');
  const request = 'source_http_request_parcel';
  const entities = [[request, req]],
    links = [];
  function link(type, from, to) {
    links.push({ type, from, to, name: 'rel_' + (links.length + 1) });
  }
  function add(type, value, key = type) {
    entities.push([key, value]);
    link(type + '_has_source_http_request', key, request);
  }
  link('source_http_request_has_source_document', request, doc);
  try {
    const site = address(r);
    const p = property(r);
    // Carver also labels PLSS components in the abbreviated legal description.
    const plss = /^SECTION (\d{1,2}) TOWNSHIP (\d{1,3}) RANGE (\d{1,3})\b/.exec(upper(r.abb_legal));
    function component(n, text) {
      if (n != null && n !== -9999 && (!Number.isSafeInteger(n) || n < 0)) throw invalid;
      if (text && n > 0 && Number(text) !== n) throw invalid;
      return text || (n > 0 ? String(n) : null);
    }
    const range = component(r.range, plss?.[3]);
    const location = {
      lot: /^(?:UNT|UNIT)$/.test(upper(r.lot)) ? null : clean(r.lot) || null,
      block: clean(r.block) || null,
      section: component(r.section, plss?.[1]),
      township: component(r.township, plss?.[2]),
      range: range ? range + (r.range_dir === 0 ? 'W' : r.range_dir === 1 ? 'E' : '') : null,
    };
    add('property', p);
    add('normalized_address', site);
    link('property_has_address', 'property', 'normalized_address');
    add('location', location);
    link('property_has_location', 'property', 'location');
    const params = Object.entries(query(r.county_pin)).map(
      ([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
    );
    add('file', {
      name: 'MnGeo Carver parcel ' + r.county_pin + '.json',
      original_url: url + '?' + params.join('&'),
    });
    link('property_has_file', 'property', 'file');

    const date = saleDate(r);
    if (date) {
      add('sales_history', { ownership_transfer_date: date });
      link('property_has_sales_history', 'property', 'sales_history');
    }

    const bill = tax(r);
    if (bill) {
      add('tax', bill);
      link('property_has_tax', 'property', 'tax');
      if (clean(r.wshd_dst) && /\bWSD$/i.test(clean(r.wshd_dst))) {
        add('tax_jurisdiction', {
          jurisdiction_name: clean(r.wshd_dst),
          jurisdiction_type: 'Water District',
        });
        link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction');
      }
    }
    const geometry = data.features[0].geometry;
    add('parcel', { parcel_identifier: r.county_pin });
    link('property_has_parcel', 'property', 'parcel');
    if (
      data.spatialReference?.wkid !== 4326 ||
      !Array.isArray(geometry?.rings) ||
      !geometry.rings.length
    )
      throw invalid;
    // ArcGIS exterior rings are clockwise. There is no hole field in the geometry schema.
    const shells = [];
    for (const ring of geometry.rings) {
      if (
        !Array.isArray(ring) ||
        ring.length < 4 ||
        ring.some((v) => !Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite)) ||
        ring[0].join() !== ring.at(-1).join() ||
        ring.some(([x, y]) => !(x > -95 && x < -92 && y > 44 && y < 46))
      )
        throw invalid;
      const area = ring
        .slice(1)
        .reduce((sum, [x, y], i) => sum + (ring[i][0] - x) * (ring[i][1] + y), 0);
      if (!area) throw invalid;
      if (area < 0) shells.push(ring);
    }
    if (shells.length === geometry.rings.length) {
      for (const [i, ring] of shells.entries()) {
        const key = 'geometry_' + (i + 1);
        add(
          'geometry',
          { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) },
          key,
        );
        link('parcel_has_geometry', 'parcel', key);
      }
    }
    const acres = r.acres_deed > 0 ? r.acres_deed : r.acres_poly;
    if (Number.isFinite(acres) && acres > 0) {
      add('lot', {
        ...blank(
          'lot_length_feet lot_width_feet landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
        ),
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560),
      });
      link('property_has_lot', 'property', 'lot');
    }
    const style = upper(r.home_style);

    const stories = /^([1-3]) STORY(?: FRAME)?$/.exec(style);
    if (stories) {
      add('structure', {
        ...blank(
          'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
        ),
        number_of_stories: Number(stories[1]),
      });
      link('property_has_structure', 'property', 'structure');
    }
    // The only reported area here is explicitly finished. Keep it at
    // aggregate living-area level on single-unit residential records only.
    if (
      !(r.num_units > 1) &&
      p.property_usage_type === 'Residential' &&
      Number.isSafeInteger(r.fin_sq_ft) &&
      r.fin_sq_ft > 0
    ) {
      add('layout', {
        ...blank(
          'flooring_material_type has_windows window_design_type window_material_type window_treatment_type furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues pool_condition pool_surface_type pool_water_quality',
        ),
        space_type: 'Living Area',
        space_type_index: '1',
        size_square_feet: r.fin_sq_ft,
        is_finished: true,
        is_exterior: false,
      });
      link('property_has_layout', 'property', 'layout');
    }
  } catch (error) {
    if (error === invalid) return reject('INVALID_PARCEL_EVIDENCE');
    throw error;
  }

  // Record field-level lineage only after the complete capture has passed validation.
  const output = Object.fromEntries(entities);
  function trace(entity, fields) {
    for (const [field, source] of Object.entries(fields)) {
      if (output[entity]?.[field] != null)
        map('parcel', ['features', 0, 'attributes', source], { entity, field });
    }
  }
  trace('property', {
    parcel_identifier: 'county_pin',
    property_legal_description_text: 'abb_legal',
    subdivision: 'plat_name',
    property_structure_built_year: 'year_built',
    number_of_units: 'num_units',
    build_status: 'emv_bldg',
    property_usage_type: ['useclass1', 'useclass2', 'useclass3', 'useclass4'].find((k) =>
      clean(r[k]),
    ),
  });
  trace('normalized_address', {
    county_name: 'co_name',
    state_code: 'state_code',
    city_name: 'postcomm',
    municipality_name: 'ctu_name',
    postal_code: 'zip',
    plus_four_postal_code: 'zip4',
    street_number: 'anumber',
    street_name: 'st_name',
    street_pre_directional_text: 'st_pre_dir',
    street_post_directional_text: 'st_pos_dir',
    street_suffix_type: 'st_pos_typ',
    unit_identifier: 'sub_id1',
  });
  trace('location', {
    lot: 'lot',
    block: 'block',
    section: r.section > 0 ? 'section' : 'abb_legal',
    township: r.township > 0 ? 'township' : 'abb_legal',
    range: r.range > 0 ? 'range' : 'abb_legal',
  });

  trace('tax', {
    tax_year: 'tax_year',
    yearly_tax_amount: 'total_tax',
    property_market_value_amount: 'emv_total',
    property_land_amount: 'emv_land',
    property_building_amount: 'emv_bldg',
  });

  trace('sales_history', { ownership_transfer_date: 'sale_date' });

  trace('parcel', { parcel_identifier: 'county_pin' });
  trace('tax_jurisdiction', { jurisdiction_name: 'wshd_dst', jurisdiction_type: 'wshd_dst' });
  trace('structure', { number_of_stories: 'home_style' });
  trace('layout', { size_square_feet: 'fin_sq_ft', is_finished: 'fin_sq_ft' });
  const size = r.acres_deed > 0 ? 'acres_deed' : 'acres_poly';
  trace('lot', { lot_type: size, lot_size_acre: size, lot_area_sqft: size });
  for (let i = 0; i < data.features[0].geometry.rings.length; i++) {
    const entity = 'geometry_' + (i + 1);
    if (output[entity])
      map('parcel', ['features', 0, 'geometry', 'rings', i], { entity, field: 'polygon' });
  }
  for (const [key, value] of entities) await writeJson(key, value);
  for (const relationship of links) await writeRelationship(relationship);
}
