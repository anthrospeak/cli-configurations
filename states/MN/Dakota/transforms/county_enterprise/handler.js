const url =
  'https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_mngeo/plan_parcels_open/FeatureServer/0/query';
function where(id) {
  return "co_code='27037' AND county_pin='" + id + "'";
}
function identifier(r) {
  if (
    r.co_code !== '27037' ||
    r.co_name !== 'Dakota' ||
    r.state_code !== 'MN' ||
    r.state_pin !== '27037-' + r.county_pin
  )
    throw Error('Dakota geography or state PIN mismatch');
  return r.county_pin;
}

function parcelQuery(id) {
  if (typeof id !== 'string' || !/^(?!0{12})\d{12}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: [where(id)],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  };
}
function getRow(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw invalidSourceRecord;
  return data.features[0].attributes;
}

function sales(r) {
  return rows([[r.sale_date, r.sale_value, null]], r.abb_legal);
}
function countWhere(date, price) {
  return "co_code='27037' AND sale_date=DATE '" + date + "' AND sale_value=" + price;
}

function rows(entries, legal) {
  const result = [];
  for (const [stamp, amount, year] of entries) {
    if (stamp == null || stamp === 0 || stamp === -9999) {
      if (amount > 0 || year > 0) throw invalidSourceRecord;
      continue;
    }
    if (!Number.isSafeInteger(stamp) || stamp % 86400000 !== 0)
      throw Error('Invalid sale timestamp');
    const date = new Date(stamp).toISOString().slice(0, 10);
    if (
      date < '1901-01-01' ||
      date > '2099-12-31' ||
      (year > 0 && Number(date.slice(0, 4)) !== year)
    )
      throw invalidSourceRecord;
    const price =
      Number.isSafeInteger(amount) &&
      amount > 0 &&
      !/\b(MULTI(?:PLE)?[- ]?(?:PARCEL|PID|PROPERTY)|BULK SALE|PARCELS|PIDS)\b/i.test(legal)
        ? amount
        : null;
    const prev = result.find((x) => x.date === date);
    if (prev && prev.price !== price) throw invalidSourceRecord;
    if (!prev)
      result.push({
        date,
        price,
        query: price
          ? { where: [countWhere(date, price)], returnCountOnly: ['true'], f: ['json'] }
          : null,
      });
  }

  return result.sort((a, b) => (a.date < b.date ? 1 : -1));
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => clean(v).toUpperCase();
const invalid =
  /\b(?:UNKNOWN|NOT AVAILABLE|UNDETERMINED|TBD|NONE|UNASSIGNED|UNNAMED|UNAVAILABLE|NULL|UNADDRESSED|N A|NA|MULTIPLE|VARIOUS|NO (?:ADDRESS|SITUS|STREET|VALUE)|NOT ASSIGNED|VACANT|LOT|BLOCK|BOX|PENDING|UNK|TBA)\b/;
const suffixes = {
  AVENUE: 'Ave',
  STREET: 'St',
  DRIVE: 'Dr',
  ROAD: 'Rd',
  COURT: 'Ct',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TRAIL: 'Trl',
  PATH: 'Path',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TERRACE: 'Ter',
  HIGHWAY: 'Hwy',
  POINT: 'Pt',
  PASS: 'Pass',
  COVE: 'Cv',
  RIDGE: 'Rdg',
  LOOP: 'Loop',
  SQUARE: 'Sq',
  CROSSING: 'Xing',
  WALK: 'Walk',
  RUN: 'Run',
  GROVE: 'Grv',
  GLEN: 'Gln',
  CURVE: 'Curv',
};
const dirs = {
  NORTH: 'N',
  SOUTH: 'S',
  WEST: 'W',
  EAST: 'E',
  NORTHEAST: 'NE',
  SOUTHEAST: 'SE',
  NORTHWEST: 'NW',
  SOUTHWEST: 'SW',
};
function code(map, s) {
  const v = upper(s);
  if (!v) return null;
  const out = Object.hasOwn(map, v)
    ? map[v]
    : Object.values(map).find((x) => x.toUpperCase() === v);
  if (!out) throw Error('Unmapped street type or direction');
  return out;
}
function address(
  number,
  name,
  type,
  pre,
  post,
  unit,
  city,
  municipality,
  zip,
  plus,
  legal,
  state = 'MN',
) {
  if (
    !/^[1-9]\d{0,5}$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) ||
    invalid.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|AND|OR|\d+|N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    throw invalidSourceRecord;
  if (
    !type ||
    !city ||
    (state === 'MN' ? !/^5[56]\d{3}$/.test(zip) : !/^\d{5}$/.test(zip)) ||
    (plus && !/^\d{4}$/.test(plus))
  )
    throw Error('Missing or invalid postal site');
  for (const town of [city, municipality])
    if (town && (!/^[A-Z][A-Z '-]+$/.test(town) || invalid.test(town)))
      throw Error('Invalid site city');
  if (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^0+$/.test(unit) || invalid.test(unit)))
    throw invalidSourceRecord;
  const explicit = upper(legal).match(/^(?:UNIT|APT) (?:NO\.? )?#?([A-Z0-9-]+)\b/);
  if (explicit && explicit[1] !== unit) throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    county_name: 'Dakota',
    city_name: city,
    municipality_name: municipality || null,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    street_number: number,
    street_name: name,
    street_suffix_type: code(suffixes, type),
    street_pre_directional_text: code(dirs, pre),
    street_post_directional_text: code(dirs, post),
    unit_identifier: unit || null,
    route_number: null,
  };
}
function parseLine(line, city, municipality, zip, plus, legal, state = 'MN') {
  const parts = /^([1-9]\d*) (.+?)(?: (?:# *|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
    upper(line),
  );
  if (!parts) throw Error('Unreadable site address');
  const words = parts[2].split(' ');
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const post = dir.test(words.at(-1)) ? words.pop() : null;
  const type = words.pop();
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null;
  return address(
    parts[1],
    words.join(' '),
    type,
    pre,
    post,
    parts[3],
    city,
    municipality,
    zip,
    plus,
    legal,
    state,
  );
}

function fields(r) {
  if (
    [
      r.anumberpre,
      r.anumbersuf,
      r.st_pre_mod,
      r.st_pre_typ,
      r.st_pre_sep,
      r.st_pos_mod,
      r.sub_id2,
      r.sub_type2,
    ].some((x) => clean(x)) ||
    !Number.isSafeInteger(r.anumber)
  )
    throw Error('Complex or missing street components');
  if (
    !['sub_id1', 'sub_type1', 'sub_id2', 'sub_type2', 'st_pre_dir', 'st_pos_dir'].every((k) =>
      Object.hasOwn(r, k),
    )
  )
    throw Error('Incomplete situs fields');
  const unit = upper(r.sub_id1);
  if (unit ? !/^(UNIT|APT|APARTMENT|SUITE|STE|#)$/.test(upper(r.sub_type1)) : clean(r.sub_type1))
    throw invalidSourceRecord;
  const site = address(
    String(r.anumber),
    upper(r.st_name),
    upper(r.st_pos_typ),
    r.st_pre_dir,
    r.st_pos_dir,
    unit,
    upper(r.postcomm),
    upper(r.ctu_name),
    clean(r.zip),
    clean(r.zip4),
    r.abb_legal,
  );
  const loc = {
    lot: clean(r.lot) || null,
    block: clean(r.block) || null,
    section: positiveText(r.section),
    township: positiveText(r.township),
    range: positiveText(r.range),
  };
  return {
    site,
    loc,
    legal: clean(r.abb_legal),
    plat: clean(r.plat_name),
    dwell: upper(r.dwell_type),
    usage: upper(r.useclass1),
    mixed: r.multi_uses === 'Yes' || !!r.useclass2,
    built: r.year_built,
    area: r.fin_sq_ft,
    units: r.num_units,
  };
}

function positiveText(v) {
  return /^\d+$/.test(v) && Number(v) > 0 ? String(Number(v)) : null;
}
function property(pid, f) {
  const legal = [f.legal, f.plat].filter(Boolean);
  if (!f.legal && f.loc.lot)
    legal.unshift('Lot ' + f.loc.lot + (f.loc.block ? ', Block ' + f.loc.block : ''));
  const p = {
    parcel_identifier: pid,
    property_legal_description_text: f.legal || f.loc.lot ? legal.join(', ') : null,
    property_type: 'LandParcel',
  };
  if (f.plat) p.subdivision = f.plat;
  if (!f.mixed) {
    if (/^RESIDENTIAL\b/.test(f.usage)) p.property_usage_type = 'Residential';
    if (f.usage === 'APARTMENT') {
      p.property_type = 'Apartment';
      p.property_usage_type = 'Residential';
    }
    if (f.usage === 'COMMERCIAL') p.property_usage_type = 'Commercial';
    if (f.usage === 'INDUSTRIAL') p.property_usage_type = 'Industrial';
    if (f.dwell === 'S.FAM.RES') p.property_type = 'SingleFamily';
    if (f.dwell === 'TWIN HOME') {
      p.property_type = 'SingleFamily';
      p.structure_form = 'SingleFamilySemiDetached';
    }
    if (f.dwell === 'TOWNHOUSE') {
      p.property_type = 'Townhouse';
      p.structure_form = 'TownhouseRowhouse';
    }
    if (f.dwell === 'CONDO' || f.dwell === 'CONDOMINIUM') p.property_type = 'Condominium';
    if (f.dwell === 'DUPLEX') p.property_type = 'Duplex';
  }
  if (Number.isSafeInteger(f.built) && f.built > 1700 && f.built < 2100) {
    p.property_structure_built_year = f.built;
    p.build_status = 'Improved';
  }
  if (Number.isSafeInteger(f.units) && f.units > 0) p.number_of_units = f.units;
  if (Number.isSafeInteger(f.area) && f.area >= 10 && p.property_usage_type === 'Residential')
    p.livable_floor_area = String(f.area);
  return p;
}

async function mapPreparedRecord({ input, readCapture, writeRelationship, writeJson }) {
  const captures = input.captures.captures;
  let seq = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq });
  async function source(name, expected) {
    const found = captures.filter((c) => c.name === name);
    const req = found[0]?.request,
      q = req?.multiValueQueryString;
    if (
      found.length !== 1 ||
      !input.capture_documents[name] ||
      req?.method !== 'GET' ||
      req.url !== url ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
    )
      throw Error('Unexpected capture request');
    const key = 'source_http_request_' + name;
    await writeJson(key, req);
    await link('source_http_request_has_source_document', key, input.capture_documents[name]);
  }
  async function add(type, value, key = type, names = ['parcel']) {
    await writeJson(key, value);
    for (const n of names)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + n);
    return key;
  }
  const data = JSON.parse(await readCapture('parcel'));
  const row = getRow(data),
    pid = identifier(row);
  await source('parcel', parcelQuery(pid));
  const f = fields(row),
    p = property(pid, f);
  await add('property', p);
  await add('normalized_address', f.site);
  await link('property_has_address', 'property', 'normalized_address');
  if (!Object.values(f.loc).some(Boolean)) throw Error('No cadastral location');
  {
    await add('location', f.loc);
    await link('property_has_location', 'property', 'location');
  }
  const original_url =
    url +
    '?' +
    Object.entries(parcelQuery(pid))
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v)
            .replaceAll('*', '%2A')
            .replaceAll("'", '%27')
            .replaceAll('%20', '+'),
      )
      .join('&');
  await add('file', {
    name: 'Dakota parcel ' + pid + ' (JSON)',
    original_url,
    file_format: null,
    document_type: null,
    ipfs_url: null,
  });
  await link('property_has_file', 'property', 'file');

  const acres = row.acres_deed > 0 ? row.acres_deed : row.acres_poly;
  const sqft = Math.round(acres * 43560);
  const style = upper(row.home_style);

  const owners = [row.owner_name, row.owner_more];
  const mailing = [row.own_add_l1, row.own_add_l2, row.own_add_l3, row.own_add_l4];

  await add('parcel', { parcel_identifier: pid });
  await link('property_has_parcel', 'property', 'parcel');
  const rings = data.features[0].geometry?.rings;
  if (rings?.length === 1) {
    const ring = rings[0];
    if (
      ring.length < 4 ||
      ring[0].join() !== ring.at(-1).join() ||
      ring.some(
        ([x, y]) =>
          !(Number.isFinite(x) && Number.isFinite(y) && x > -94 && x < -92 && y > 44 && y < 45),
      )
    )
      throw invalidSourceRecord;
    await add('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    });
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  const empty = (keys) => Object.fromEntries(keys.map((k) => [k, null]));
  if (acres > 0 || sqft > 0) {
    const lot = empty([
      'lot_type',
      'lot_length_feet',
      'lot_width_feet',
      'lot_area_sqft',
      'landscaping_features',
      'view',
      'fencing_type',
      'fence_height',
      'fence_length',
      'driveway_material',
      'driveway_condition',
      'lot_condition_issues',
    ]);
    if (acres > 0) lot.lot_size_acre = acres;
    if (Number.isSafeInteger(sqft) && sqft > 0) lot.lot_area_sqft = sqft;
    await add('lot', lot);
    await link('property_has_lot', 'property', 'lot');
  }
  const structure = empty([
    'architectural_style_type',
    'attachment_type',
    'exterior_wall_material_primary',
    'exterior_wall_material_secondary',
    'exterior_wall_condition',
    'exterior_wall_insulation_type',
    'flooring_material_primary',
    'flooring_material_secondary',
    'subfloor_material',
    'flooring_condition',
    'interior_wall_structure_material',
    'interior_wall_surface_material_primary',
    'interior_wall_surface_material_secondary',
    'interior_wall_finish_primary',
    'interior_wall_finish_secondary',
    'interior_wall_condition',
    'roof_covering_material',
    'roof_underlayment_type',
    'roof_structure_material',
    'roof_design_type',
    'roof_condition',
    'roof_age_years',
    'gutters_material',
    'gutters_condition',
    'roof_material_type',
    'foundation_type',
    'foundation_material',
    'foundation_waterproofing',
    'foundation_condition',
    'ceiling_structure_material',
    'ceiling_surface_material',
    'ceiling_insulation_type',
    'ceiling_height_average',
    'ceiling_condition',
    'exterior_door_material',
    'interior_door_material',
    'window_frame_material',
    'window_glazing_type',
    'window_operation_type',
    'window_screen_material',
    'primary_framing_material',
    'secondary_framing_material',
    'structural_damage_indicators',
  ]);
  if (style === 'TWO STORY') structure.number_of_stories = 2;
  if (style === 'ONE STORY') structure.number_of_stories = 1;
  if (style === 'RAMBLER' || style === 'RANCH') structure.architectural_style_type = 'Ranch';

  if (f.dwell === 'TWIN HOME') structure.attachment_type = 'SemiDetached';
  if (Object.values(structure).some(Boolean)) {
    await add('structure', structure);
    await link('property_has_structure', 'property', 'structure');
  }
  // The first Dakota owner field and the additional name use different orders in the state feed.
  function parties(raw, firstLast) {
    if (
      !raw ||
      invalid.test(raw) ||
      /\b(?:TSTE|TRUST|TRUSTEE|ESTATE|HEIRS|BANK|ET AL|TR|JR|SR|II|III|IV|CITY|COUNTY|SCHOOL|HOMES|ASSOCIATION|ASSN|REALTY|CHURCH|FOUNDATION|PROPERTIES|INVESTMENTS|HOLDINGS|CO|COMPANY|LLC|INC|LP|LTD|CORP|LLP|PARTNERS|GROUP|FUND)\b/.test(
        raw,
      )
    )
      return [];
    const words = raw.split(' ');
    const last = firstLast ? words.pop() : words.shift();
    if (!/^[A-Z]{2,}$/.test(last)) return [];
    const parts = words.join(' ').split(' & ');
    if (
      parts.length > 2 ||
      parts.some((s) => !/^[A-Z]{2,}(?: [A-Z]+)?$/.test(s)) ||
      (parts.length === 2 && parts[1].includes(' '))
    )
      return [];
    const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null);
    return parts.map((s) => {
      const [first, middle] = s.split(' ');
      return {
        first_name: title(first),
        middle_name: title(middle),
        last_name: title(last),
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      };
    });
  }
  const primary = [];
  let n = 0;
  for (const [i, name] of owners.map(upper).entries()) {
    if (!name || owners.map(upper).indexOf(name) !== i) continue;
    if (/^[A-Z0-9 .'-]+ (?:LLC|INC|CORP|LTD|LLP|LP)\.?$/.test(name)) {
      const key = await add('company', { name, sunbiz_document_number: null }, 'company_' + ++n);
      await link('company_has_property', key, 'property');
      if (!i) primary.push(['company', key]);
    } else
      for (const person of parties(name, i > 0)) {
        const key = await add('person', person, 'person_' + ++n);
        await link('person_has_property', key, 'property');
        if (!i) primary.push(['person', key]);
      }
  }
  // Parse a mailing record independently. Its city, ZIP or direction never supplies a situs component.
  if (primary.length && !clean(mailing[1]) && !clean(mailing[3])) {
    const m = /^([A-Z '-]+),? ([A-Z]{2}) ((?!00000)\d{5})(?:-(\d{4}))?$/.exec(upper(mailing[2]));
    let mail;
    if (
      m &&
      /^(?:AL|AK|AZ|AR|CA|CO|CT|DC|DE|FL|GA|HI|IA|ID|IL|IN|KS|KY|LA|MA|MD|ME|MI|MN|MO|MS|MT|NC|ND|NE|NH|NJ|NM|NV|NY|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VA|VT|WA|WI|WV|WY)$/.test(
        m[2],
      )
    ) {
      const line = upper(mailing[0]);
      const route =
        /^([1-9]\d*) (STATE|US) (?:HWY|HIGHWAY) (\d+)(?: (?:STE|SUITE|UNIT) ([A-Z0-9-]+))?$/.exec(
          line,
        );
      const floor = /^(.+) (?:FL|FLOOR) (\d+)$/.exec(line);
      try {
        if (route) {
          mail = address(
            route[1],
            route[2],
            'Hwy',
            null,
            null,
            route[4],
            m[1],
            null,
            m[3],
            m[4],
            null,
            m[2],
          );
          mail.route_number = route[3];
        } else {
          mail = parseLine(floor ? floor[1] : line, m[1], null, m[3], m[4], null, m[2]);
          if (floor && mail.unit_identifier) mail = null;
          else if (floor) mail.unit_identifier = 'FL ' + floor[2];
        }
      } catch {
        /* Leave unsupported mailing formats in the response. */
      }
    }
    if (mail) {
      delete mail.county_name;
      const key = await add('normalized_address', mail, 'normalized_address_mail');
      for (const [type, owner] of primary) await link(type + '_has_mailing_address', owner, key);
    }
  }

  // Use only the label on the published tax roll. Market year is a separate valuation vintage.
  if (
    Number.isInteger(row.tax_year) &&
    row.tax_year >= 1900 &&
    row.tax_year <= 2099 &&
    Number.isFinite(row.total_tax) &&
    row.total_tax >= 0
  ) {
    const tax = {
      tax_year: row.tax_year,
      yearly_tax_amount: row.total_tax,
      property_building_amount: null,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    };
    if (row.mkt_year === row.tax_year - 1 || row.mkt_year === row.tax_year) {
      const { emv_land: l, emv_bldg: b, emv_total: t } = row;
      if ([l, b, t].every((v) => Number.isFinite(v) && v >= 0) && l + b !== t)
        throw Error('Conflicting market values');
      if (Number.isFinite(l) && l >= 0) tax.property_land_amount = l;
      if (Number.isFinite(b) && b >= 0) tax.property_building_amount = b;
      if (Number.isFinite(t) && t >= 0) tax.property_market_value_amount = t;
    }
    await add('tax', tax);
    await link('property_has_tax', 'property', 'tax');
  }

  let expected = 1;
  for (const [i, s] of sales(row).entries()) {
    const sale = { ownership_transfer_date: s.date };
    const names = ['parcel'];
    if (s.query) {
      const name = 'allocation' + i;
      await source(name, s.query);
      expected++;
      names.push(name);
      const result = JSON.parse(await readCapture(name));
      if (
        result.error ||
        result.exceededTransferLimit ||
        !Number.isSafeInteger(result.count) ||
        result.count < 1
      )
        throw Error('Invalid allocation count');
      // A repeated date and consideration may cover multiple parcels.
      if (result.count === 1) sale.purchase_price_amount = s.price;
    }
    const key = await add('sales_history', sale, 'sales_history_' + i, names);

    await link('property_has_sales_history', 'property', key);
  }
  if (captures.length !== expected) throw invalidSourceRecord;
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
