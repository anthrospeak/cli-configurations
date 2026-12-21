// Salt Lake County Assessor Parcel Viewer. Each tab is requested directly by parcel.
const root = 'https://apps.saltlakecounty.gov/assessor/new/javaapi2/';
const valid = (id) => typeof id === 'string' && /^(?!0{14})\d{14}$/.test(id);
const text = (s) =>
  s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
function rows(html) {
  if (
    !html ||
    !/<\/table>/i.test(html) ||
    /<script|captcha|login required|access denied/i.test(html)
  )
    throw Error('Missing or restricted record');
  return Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr[^>]*>/gi), (r) =>
    r[1]
      .split(/<td\b[^>]*>/i)
      .slice(1)
      .map(text),
  ).filter((row) => row.some(Boolean));
}
function fields(table) {
  const result = {};
  for (const row of table) {
    if (row.length === 1) continue;
    const [key, value] = row;
    if (row.length !== 2 || !key || Object.hasOwn(result, key))
      throw invalidSourceRecord;
    result[key] = value;
  }
  return result;
}
function amount(v) {
  if (!/^\$?\s*(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(v))
    throw Error('Invalid valuation');
  const n = Number(v.replace(/[$, ]/g, ''));
  if (!Number.isSafeInteger(n)) throw Error('Unsafe amount');
  return n;
}
function valuation(year, land, building, total, rate) {
  if (!/^20\d\d$/.test(year) || (rate && !/^0?\.\d+$/.test(rate)))
    throw invalidSourceRecord;
  const a = amount(land),
    b = amount(building),
    c = amount(total);
  if (a + b !== c) throw Error('Conflicting valuation');
  const value = {
    tax_year: Number(year),
    property_land_amount: a,
    property_building_amount: b,
    property_market_value_amount: c,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (rate) value.millage_rate = Number(rate) * 1000;
  return value;
}
function parcel(html, id) {
  const t = rows(html),
    p = fields(t);
  const years = t.filter((r) => /^Valuation \/ Tax Year /.test(r[0]));
  if (
    !valid(id) ||
    p['Parcel Record'] !== id ||
    !p.Address ||
    years.length !== 1
  )
    throw invalidSourceRecord;
  const site = siteOf({ street: p.Address });
  const year = years[0][0].split(' ').at(-1);
  const now = valuation(
    year,
    p['Land Value'],
    p['Building Value'],
    p['Final Value:'],
  );
  const legal = text(html).split('Legal Description:');
  if (legal.length !== 2) throw Error('Missing legal field');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal[1].trim() || null,
  };
  if (p['Municipal Zone'] && !invalid.test(clean(p['Municipal Zone'])))
    property.zoning = p['Municipal Zone'];
  return { property, site, now, acres: Number(p['Total Acreage']) };
}
function history(html, now) {
  const [title, header, ...rest] = rows(html);
  if (
    title?.[0] !== 'Value History / Tax Year ' + now.tax_year ||
    header?.join('|') !== '|Rec ID|Land $|Building $|Final $|Tax Rate' ||
    !rest.length
  )
    throw invalidSourceRecord;
  return rest.map((r, i) => {
    if (r.length !== 6 || r[1] !== '1' || Number(r[0]) !== now.tax_year - i - 1)
      throw Error('Conflicting history');
    return valuation(r[0], ...r.slice(2));
  });
}
function residence(html, id) {
  const p = fields(
    rows(html.slice(html.lastIndexOf('<tr', html.indexOf('Residence Record')))),
  );
  if (
    p['Residence Record'] !== '1' ||
    !html.includes('sketch2.cfm?parcel=' + id + '&') ||
    Array.from(html.matchAll(/\?parcel=(\d+)/gi)).some((m) => m[1] !== id)
  )
    throw invalidSourceRecord;
  return p;
}
function land(html, acres) {
  const tables = Array.from(html.matchAll(/<table\b[\s\S]*?<\/table>/gi), (m) =>
    Array.from(m[0].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (c) =>
      text(c[1]),
    ),
  );
  if (
    tables.length !== 2 ||
    tables[0][0] !== 'Land Record' ||
    tables[1][1] !== '1'
  )
    throw invalidSourceRecord;
  const data = Object.fromEntries(tables[0].map((k, i) => [k, tables[1][i]]));
  if (
    data['Lot Use'] !== 'RESIDENTIAL' ||
    !acres ||
    Number(data.Acres) !== acres
  )
    throw invalidSourceRecord;
  return data;
}

const tabs = ['parcel', 'value_history', 'residence2', 'land_record'];
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    WAY: 'Way',
    TERRACE: 'Ter',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'UT') {
  const grid = /^[1-9]\d{0,4}$/.test(name) && /^[NSEW]$/.test(post) && !type;
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (!/[A-Z]/.test(name) && !grid) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type &&
      !grid &&
      !/^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (typeof a.street !== 'string') throw invalidSourceRecord;
  if (/[,;&/]|[\r\n]/.test(a.street))
    throw invalidSourceRecord;
  const line = clean(a.street).replace(/\.(?= |$)/g, '');
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw invalidSourceRecord;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalidSourceRecord;

  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length >= 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Salt Lake',
  };
}

async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures;
  const id = caps.find((c) => c.name === 'parcel')?.request
    ?.multiValueQueryString?.parcel?.[0];
  if (
    !valid(id) ||
    ctx.input.captures.sourceUrl !== root + 'parcel.cfm?parcel=' + id ||
    caps.length !== tabs.length
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: [type, from, to].join('_') });
  const source = (tab) => 'source_http_request_' + tab;
  async function emit(type, data, tab = 'parcel', suffix = '') {
    const name = type + suffix;
    await ctx.writeJson(name, data);
    await link(type + '_has_source_http_request', name, source(tab));
    return name;
  }
  const pages = {};
  for (const tab of tabs) {
    const label = tab.replace('_', '-'),
      c = caps.find((x) => x.name === label),
      r = c?.request;
    if (
      !r ||
      r.method !== 'GET' ||
      r.url !== root + tab + '.cfm' ||
      Object.keys(r).length !== 3 ||
      JSON.stringify(r.multiValueQueryString) !==
        JSON.stringify({ parcel: [id] }) ||
      c.type !== 'html' ||
      c.path !== 'captures/' + label + '.html' ||
      !ctx.input.capture_documents[label]
    )
      throw invalidSourceRecord;
    pages[tab] = await ctx.readCapture(label);
    await ctx.writeJson(source(tab), r);
    await link(
      'source_http_request_has_source_document',
      source(tab),
      ctx.input.capture_documents[label],
    );
    const file = await emit(
      'file',
      {
        name: 'Salt Lake County Assessor ' + tab.replace('_', ' ') + ' ' + id,
        original_url: r.url + '?parcel=' + id,
      },
      tab,
      '_' + tab,
    );
  }
  const { site, property, acres, now } = parcel(pages.parcel, id);
  const prior = history(pages.value_history, now);
  const county = tabs.includes('land_record');
  // County only
  const r = residence(pages.residence2, id),
    l = land(pages.land_record, acres);
  const numeric = (v) => Number(v?.replaceAll(',', '') || 0);
  property.property_usage_type = 'Residential';
  for (const [key, label] of [
    ['property_structure_built_year', 'Year Built'],
    ['property_effective_built_year', 'Effective Year Built'],
  ]) {
    const value = numeric(r[label]);
    if (!Number.isInteger(value) || value < 1800 || value > now.tax_year)
      throw Error('Invalid residence year');
    property[key] = value;
  }
  if (r['Percent Complete'] === '100') property.build_status = 'Improved';
  await emit('property', property);
  // The residence record is restricted to one building on one lot.
  if (r.RCN) now.building_replacement_cost_amount = amount(r.RCN);
  if (r.RCNLD) now.building_depreciated_value_amount = amount(r.RCNLD);
  if (
    now.building_depreciated_value_amount > now.building_replacement_cost_amount
  )
    throw Error('Inconsistent depreciated cost');
  const s = {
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
  s.number_of_stories = numeric(r['Number of Stories']) || null;
  if (r['Finished Basement Area'])
    s.finished_basement_area = numeric(r['Finished Basement Area']);
  if (s.finished_basement_area > numeric(r['Basement Area']))
    throw invalidSourceRecord;
  await link(
    'property_has_structure',
    'property',
    await emit('structure', s, 'residence2'),
  );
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
  lot.lot_size_acre = acres;
  if (l['Sqr. Feet']) lot.lot_area_sqft = numeric(l['Sqr. Feet']);
  lot.driveway_material =
    {
      CONCRETE: 'Concrete',
      ASPHALT: 'Asphalt',
      GRAVEL: 'Gravel',
      PAVERS: 'Pavers',
    }[l['Driveway Type']] ?? null;
  if (l['Street Finish'] === 'PAVED') lot.lot_type = 'PavedRoad';
  await link(
    'property_has_lot',
    'property',
    await emit('lot', lot, 'land_record'),
  );
  const u = {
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
  if (r['Central AC'] === 'Y') u.cooling_system_type = 'CentralAir';
  if (l.Sewer === 'PUBLIC') u.sewer_type = 'Public';
  if (l.Sewer === 'SEPTIC') u.sewer_type = 'Septic';
  if (u.cooling_system_type || u.sewer_type) {
    await link(
      'property_has_utility',
      'property',
      await emit('utility', u, 'land_record'),
    );
    if (u.cooling_system_type)
      await link(
        'utility_has_source_http_request',
        'utility',
        source('residence2'),
      );
  }
  await link(
    'property_has_parcel',
    'property',
    await emit('parcel', { parcel_identifier: id }),
  );
  await link(
    'property_has_source_http_request',
    'property',
    source('residence2'),
  );
  await link(
    'property_has_source_http_request',
    'property',
    source('land_record'),
  );
  // Annual
  if (!county) await emit('property', property);
  for (const tab of tabs)
    await link('property_has_file', 'property', 'file_' + tab);
  const legal = property.property_legal_description_text || '';
  const lotID = /^LOT (\d+[A-Z]?),? (?!AND |& |THRU |TO |LOT |\d+[, ])/i.exec(
    legal,
  )?.[1];
  const block = /\b(?:BLK|BLOCK) (\w+)\b/i.exec(legal)?.[1];
  if (!lotID || /\b(?:AND|&) LOT |\bLOTS |\bLOT .*\bLOT /i.test(legal))
    throw invalidSourceRecord;
  await link(
    'property_has_location',
    'property',
    await emit('location', {
      lot: lotID,
      block: block ?? null,
      latitude: null,
      longitude: null,
      section: null,
      range: null,
      township: null,
    }),
  );
  await link(
    'property_has_address',
    'property',
    await emit('normalized_address', site),
  );
  if (county)
    await emit('tax_jurisdiction', {
      jurisdiction_name: 'Salt Lake County',
      jurisdiction_type: 'County',
    });
  else
    await link(
      'property_has_tax_authority',
      'property',
      await emit('tax_authority', {
        authority_name: 'Salt Lake County',
        authority_category: 'County',
        authority_account_identifier: null,
      }),
    );
  for (const value of [now, ...prior]) {
    if (value.millage_rate != null)
      value.millage_rate = Number(value.millage_rate.toFixed(7));
    const tab = value === now ? 'parcel' : 'value_history';
    const tax = await emit('tax', value, tab, '_' + value.tax_year);
    await link('property_has_tax', 'property', tax);
    if (county) {
      await link('tax_has_tax_jurisdiction', tax, 'tax_jurisdiction');
      if (
        value === now &&
        (value.building_replacement_cost_amount != null ||
          value.building_depreciated_value_amount != null)
      )
        await link('tax_has_source_http_request', tax, source('residence2'));
    } else {
      await link('tax_has_file', tax, 'file_' + tab);
      if (value === now) await link('tax_has_authority', tax, 'tax_authority');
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
