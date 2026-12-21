// Ramsey County via MnGeo's opt-in open parcels, Minnesota GAC parcel standard.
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
  if (typeof id !== 'string' || !/^(?!0{12})\d{12}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: [`co_code='27123' AND county_pin='${id}'`],
    outFields: ['*'],
    returnGeometry: ['true'], outSR: ['4326'],
    f: ['json'],
  };
}
function parcel(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const feature = data.features[0],
    r = feature.attributes;
  if (
    r.co_code !== '27123' ||
    r.co_name !== 'Ramsey' ||
    r.state_code !== 'MN' ||
    r.state_pin !== '27123-' + r.county_pin ||
    r.n_standard !== 0
  )
    throw Error('Conflicting or nonstandard parcel');
  if (
    ![
      'anumber',
      'st_name',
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
    unit = upper(r.sub_id1),
    type = upper(r.sub_type1);
  if (upper(r.st_pos_typ) === 'TURN') throw Error('Unsupported Turn street suffix');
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
    /\b(?:APT|STE|SUITE|UNIT|AND|APARTMENT|BLDG)\b/.test(name)
  )
    throw invalidSourceRecord;
  if (
    (type && !['UNIT', 'APARTMENT', 'SUITE', 'GARAGE'].includes(type)) ||
    (type && !unit) ||
    (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || placeholder.test(unit)))
  )
    throw invalidSourceRecord;
  for (const m of upper(r.abb_legal).matchAll(
    /\b(?:UNIT|APARTMENT|SUITE)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/g,
  ))
    if (m[1] !== unit) throw invalidSourceRecord;
  if (unit && type === 'GARAGE') throw invalidSourceRecord;
  if (upper(r.dwell_type) === 'CONDO' && !unit) throw invalidSourceRecord;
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
function bills(r) {
  const amount = (v) => {
    if (v == null || v === 0 || v === -9999) return null;
    if (!Number.isFinite(v) || v < 0) throw Error('Invalid tax amount');
    return v;
  };
  const rows = [];
  for (const [year, market, land, building, total, due] of [
    [r.tax_year, r.mkt_year, r.emv_land, r.emv_bldg, r.emv_total, r.total_tax],
  ]) {
    if (!year && ![market, land, building, total, due].some(amount)) continue;
    if (
      !Number.isInteger(year) ||
      year < 1901 ||
      year > new Date(r.exp_date).getUTCFullYear() + 1 ||
      rows.some((b) => b.tax_year === year)
    )
      throw invalidSourceRecord;
    const t = {
      tax_year: year,
      yearly_tax_amount: amount(due),
      property_building_amount: null,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    };
    if ([land, building, total].some(amount)) {
      if (market !== year - 1) throw invalidSourceRecord;
      if (total > 0 && land > 0 && building > 0 && Math.abs(land + building - total) > 0.01)
        throw Error('Inconsistent estimated values');
      if (amount(total)) t.property_market_value_amount = total;
      t.property_land_amount = amount(land);
      t.property_building_amount = amount(building);
    }
    if (
      t.yearly_tax_amount ||
      t.property_market_value_amount ||
      t.property_land_amount ||
      t.property_building_amount
    )
      rows.push(t);
  }
  return rows;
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
  const year = new Date(r.exp_date).getUTCFullYear();
  if (Number.isInteger(r.year_built) && r.year_built > 1700 && r.year_built <= year)
    p.property_structure_built_year = r.year_built;

  if (r.emv_bldg > 0) p.build_status = 'Improved';
  if (Number.isSafeInteger(r.num_units) && r.num_units > 0) p.number_of_units = r.num_units;
  const type = upper(r.dwell_type);
  if (![r.useclass2, r.useclass3, r.useclass4].some(clean) && !/^Y/.test(upper(r.multi_uses))) {
    const use = upper(r.useclass1);
    if (
      /\b(?:RESIDENTIAL|APARTMENT|LOW INC RENTAL)\b/.test(use) ||
      /^(?:SINGLE FAMILY DWELLING|CONDO$|TOWNHOME|APARTMENTS )/.test(type)
    )
      p.property_usage_type = 'Residential';
    else if (/\bCOMMERCIAL\b/.test(use)) p.property_usage_type = 'Commercial';
    else if (/\bINDUSTRIAL\b/.test(use)) p.property_usage_type = 'Industrial';
    else if (/\bAGRICULTURAL\b/.test(use)) p.property_usage_type = 'Agricultural';
  }
  if (/^SINGLE FAMILY DWELLING/.test(type)) p.property_type = 'SingleFamily';
  if (type === 'CONDO') {
    p.property_type = 'Unit';
    p.ownership_estate_type = 'Condominium';
    if (upper(r.home_style) === 'CONDO/APT') p.structure_form = 'ApartmentUnit';
  }
  if (/^TOWNHOME/.test(type)) p.structure_form = 'TownhouseRowhouse';
  if (/^APARTMENTS 4-6/.test(type)) p.structure_form = 'MultiFamilyLessThan10';
  if (/^DUPLEX\b/.test(type)) p.structure_form = 'Duplex';

  return p;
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
  const location = {
    lot: clean(r.lot) || null,
    block: clean(r.block) || null,
    section: r.section > 0 ? String(r.section) : null,
    township: r.township > 0 ? String(r.township) : null,
    range:
      r.range > 0 ? String(r.range) + (r.range_dir === 0 ? 'W' : r.range_dir === 1 ? 'E' : '') : null,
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
    name: 'MnGeo Ramsey parcel ' + r.county_pin + '.json',
    original_url: url + '?' + params.join('&'),
  });
  await link('property_has_file', 'property', 'file');
  if (captures.length !== 1) throw invalidSourceRecord;
  const records = bills(r);
  if (!records.length) throw Error('Missing tax record');
  for (const bill of records) {
    const key = 'tax_' + bill.tax_year;
    await add('tax', bill, key);
    await link('property_has_tax', 'property', key);
    await link('tax_has_file', key, 'file');
    if (bill.tax_year !== r.tax_year) continue;
    // The district and homestead fields are current only.
    const districts = [['County', 'Ramsey County', null]];
    for (const [category, name, id] of districts) {
      if (!name && !id) continue;
      const k = 'tax_authority_' + category.split(' ')[0].toLowerCase();
      await add(
        'tax_authority',
        { authority_name: name, authority_category: category, authority_account_identifier: id },
        k,
      );
      await link('property_has_tax_authority', 'property', k);
      await link('tax_has_authority', key, k);
      if (category === 'County' && /^Y(?:ES)?$/.test(upper(r.homestead))) {
        await add('tax_exemption', { tax_year: bill.tax_year, exemption_type: 'Homestead' });
        await link('tax_has_exemptions', key, 'tax_exemption');
      }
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["consideration"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
