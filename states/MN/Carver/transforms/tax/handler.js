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

    const bill = tax(r);
    if (bill) {
      add('tax', bill);
      link('property_has_tax', 'property', 'tax');
    }

    if (!bill) return skip('NO_REPORTED_TAX_VALUES');
    link('tax_has_file', 'tax', 'file');
    if (['YES', 'FRACTIONAL'].includes(upper(r.homestead))) {
      add('tax_exemption', { exemption_type: 'Homestead', tax_year: bill.tax_year });
      link('tax_has_exemptions', 'tax', 'tax_exemption');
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
  trace('tax_exemption', { exemption_type: 'homestead', tax_year: 'tax_year' });
  for (const [key, value] of entities) await writeJson(key, value);
  for (const relationship of links) await writeRelationship(relationship);
}
