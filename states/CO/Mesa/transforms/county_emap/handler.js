import * as cheerio from 'cheerio';
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const valid = (id) => typeof id === 'string' && /^[1-9]\d{3}-\d{3}-\d{2}-\d{3}$/.test(id);
function address(raw) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9 .'/\-]+?)(?: #([A-Z0-9-]+))?, ([A-Z][A-Z '-]*), CO (8\d{4})(?:-(\d{4}))?$/.exec(
      raw,
    );
  if (
    !m ||
    /^9{5}/.test(m[1]) ||
    /^(?:[-0]+)$/.test(m[3]) ||
    /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|UNASSIGNED|UNADDRESSED|NONE|NO SITE|NO SITUS|NO STREET|ADDRESS|VACANT|MULTIPLE|VARIOUS|TBD|TBA|PENDING|REDACTED|WITHHELD|CONFIDENTIAL|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|UNAVAILABLE|NULL|N A|NA|N\/A|PO BOX|P O BOX|LOT|UNIT|APT|STE|SUITE|BLDG|X{2,})\b/.test(
      raw.replaceAll('.', ''),
    )
  )
    throw invalidSourceRecord;
  const words = m[2].split(' '),
    direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const suffix =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres Aly'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1));
  if (suffix) words.pop();
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null;
  if (
    !words.length ||
    words.some((w) => direction.test(w) || !/^([A-Z0-9][A-Z0-9'.-]*|\d+\/\d+)$/.test(w)) ||
    (!suffix && !/^HIGHWAY \d+( AND \d+)?$/.test(m[2]))
  )
    throw Error('Unsupported street format');
  return {
    street_number: m[1],
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix || null,
    street_post_directional_text: null,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: m[4],
    state_code: 'CO',
    postal_code: m[5],
    plus_four_postal_code: m[6] || null,
    county_name: 'Mesa',
    country_code: 'US',
  };
}

const base = 'https://emap.mesacounty.us/assessor_lookup/';
const report = base + 'Assessor_Parcel_Report.aspx';
function identify($, id, account) {
  function field(key) {
    const n = $('[id="lbl_' + key + '"]');
    if (n.length !== 1) throw Error('Missing or repeated ' + key);
    return clean(n.text());
  }
  if (
    !valid(id) ||
    field('ParcelNumber') !== id ||
    !/^R\d{6,}$/.test(account) ||
    field('AccountNumber') !== account ||
    field('MultipleAddress')
  )
    throw invalidSourceRecord;
  const lines =
    field('Location') &&
    $('#lbl_Location')
      .html()
      .split(/<br\s*\/?>/i)
      .map(clean);
  if (lines.length !== 2) throw Error('No unique property address');
  const raw = lines.join(', ');
  return { field, raw, site: address(raw) };
}

function numeric(s) {
  const v = clean(s);
  if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(v)) throw Error('Invalid numeric field');
  return Number(v.replace(/[$,]/g, ''));
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures;
  if (caps.length !== 1 || caps[0].request.method !== 'GET')
    throw Error('Expected one Mesa record');
  const { name, request } = caps[0];
  const data = readRecord(name, request, await readCapture(name));
  const { id, site, legal, url, usage, bldgs, point, zoning } = data;
  let seq = 0;
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++seq, type, from, to });
  async function entity(type, key, fields) {
    await writeJson(key, fields);
    await link(type + '_has_source_http_request', key, 'source_http_request');
  }
  await writeJson('source_http_request', request);
  const prop = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: 'LandParcel',
  };
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural', 'Recreational'].includes(usage))
    prop.property_usage_type = usage;
  if (zoning) prop.zoning = zoning;
  if (bldgs.length) prop.build_status = 'Improved';
  if (bldgs.length === 1) {
    const b = bldgs[0];
    if (+b.units > 0 && Number.isInteger(+b.units)) prop.number_of_units = +b.units;
    if (/^(?:1[789]|20)\d\d$/.test(b.ayb)) prop.property_structure_built_year = +b.ayb;
    if (/^(?:1[789]|20)\d\d$/.test(b.eyb)) prop.property_effective_built_year = +b.eyb;
    if (+b.area >= 10 && Number.isInteger(+b.area)) prop.area_under_air = String(b.area);
  }
  const lot = legal.match(/^LOT (\w+)\b/);
  const block = legal.match(/\bBL(?:OC)?K (\w+)\b/);
  const survey = legal.match(/\bSEC (\d{1,2}) (\d+[NS]) (\d+[EW])\b/);
  const sub = legal.match(/^LOT \w+ (?:BLK \w+ )?(.+? (?:SUBDIVISION|ESTATES))\b/);
  if (sub) prop.subdivision = sub[1];
  await entity('property', 'property', prop);
  await entity('normalized_address', 'normalized_address', site);
  await link('property_has_address', 'property', 'normalized_address');
  await entity('location', 'location', {
    lot: lot?.[1] ?? null,
    block: block?.[1] ?? null,
    section: survey?.[1] ?? null,
    township: survey?.[2] ?? null,
    range: survey?.[3] ?? null,
    ...point,
  });
  await link('property_has_location', 'property', 'location');
  await entity('file', 'file', { name: 'Mesa County parcel ' + id, original_url: url });
  await link('property_has_file', 'property', 'file');
  return { ...data, link, entity };
}

function readRecord(name, request, body) {
  const id = /^parcel-(.+)$/.exec(name)?.[1];
  const q = request.multiValueQueryString;
  if (
    request.url !== report ||
    Object.keys(q || {}).join() !== 'Account' ||
    !Array.isArray(q.Account) ||
    q.Account.length !== 1
  )
    throw Error('Wrong Mesa report request');
  const account = q.Account[0],
    $ = cheerio.load(body);
  const { field, site } = identify($, id, account);
  const point = { latitude: Number(field('Lat')), longitude: Number(field('lon')) };
  if (
    !(
      point.latitude > 38 &&
      point.latitude < 40 &&
      point.longitude < -107 &&
      point.longitude > -110
    )
  )
    throw invalidSourceRecord;
  const bldgs = [];
  $('.bldgAttWrap').each((i, node) => {
    const b = {};
    $(node)
      .find('.bldgattr > div')
      .each((_, row) => {
        const spans = $(row).children('span');
        const label = clean(spans.first().text()).replace(/:$/, '');
        if (spans.length !== 2 || Object.hasOwn(b, label)) throw Error('Ambiguous building field');
        b[label] = clean(spans.last().text());
      });
    bldgs.push({
      ...b,
      units: b.Units,
      ayb: b['Actual Year Built'],
      eyb: b['Effective Year Built'],
      area: clean(b['Heated SQ. FT.']).replaceAll(',', ''),
      beds: b.Bedrooms,
      baths: b.Bathrooms,
      style: b['Arch Desc'],
    });
  });
  const acres = clean($('#gdv_TaxValues_lbl_ApproxAcres b').text()).match(
    /^Approximate Acres: ([\d,.]+)$/,
  )?.[1];
  const mailing = $('#lbl_MailingAddress')
    .html()
    ?.split(/<\/?br\s*\/?>/i)
    .map(clean)
    .join(', ');
  return {
    id,
    site,
    $,
    point,
    bldgs,
    usage: field('PropUseDesc'),
    legal: field('LEGALSUMMARY'),
    url: report + '?Account=' + account,
    owners: [field('OwnerLastFirst'), field('JointOwner')],
    mailing,
    acres: acres ? numeric(acres) : null,
  };
}
function table($, id, columns) {
  const grid = $('[id="' + id + '"]');
  if (!grid.length) return [];
  if (
    grid.length !== 1 ||
    grid
      .find('th')
      .toArray()
      .map((e) => clean($(e).text()))
      .join('|') !== columns
  )
    throw Error('Unexpected columns in ' + id);
  return grid
    .find('tr')
    .has('td')
    .toArray()
    .map((row) => {
      const cells = $(row)
        .children('td')
        .toArray()
        .map((e) => clean($(e).text()));
      if (cells.length !== columns.split('|').length) throw Error('Incomplete ' + id + ' row');
      return { cells, row: $(row) };
    });
}

function transfers({ $, legal }) {
  const rows = table(
    $,
    'gdv_SalesDeeds',
    'Date|Price|Reception Number(Click for Recorded Document)|Document Type',
  );
  const records = [],
    seen = new Set();
  const previous = clean($('#frparcel').text());
  const related = clean($('#lbl_assocpar').text());
  const ambiguous =
    !!(related && related !== 'N/A') ||
    /\b(?:MULTI[- ]?PARCEL|BULK|PACKAGE|OTHER PARCELS)\b/i.test(legal);
  for (const {
    cells: [day, price, ref, type],
    row,
  } of rows) {
    if (!day && ref === 'Search Clerk Records') continue;
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(day);
    if (!m || +m[3] < 1800) throw Error('Invalid conveyance date');
    const iso = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-');
    if (new Date(iso).toISOString().slice(0, 10) !== iso || iso === '1899-12-30')
      throw invalidSourceRecord;
    const href = row.find('a').attr('href');
    const doc = href?.match(/[?&]ClerkFileNumber=([^&]+)/i);
    if (doc && doc[1] !== ref) throw Error('Conflicting reception number');
    if (ref && seen.has(ref)) throw Error('Duplicate instrument');
    seen.add(ref);
    // Court filings, certificates of purchase, easements and affidavits alone do not evidence a transfer.
    const bulk = /\b(?:MULTI[- ]?PARCEL|MULTIPLE PARCELS|BULK|PACKAGE)\b/i.test(row.text());
    const label = type
      .toUpperCase()
      .replace(/\s*\(?(?:MULTI[- ]?PARCEL|MULTIPLE PARCELS|BULK|PACKAGE)\)?$/, '')
      .replace(/[ _]/g, '');
    let kind;
    if (/^(?:WARRANTYDEED|WD)(?:JT|TC)?$/.test(label)) kind = 'Warranty Deed';
    else if (/^(?:SPECIALWARRANTYDEED|SWD)(?:JT|TC)?$/.test(label)) kind = 'Special Warranty Deed';
    else if (/^(?:QUITCLAIMDEED|QCD)(?:JT|TC)?$/.test(label)) kind = 'Quitclaim Deed';
    else if (/^(?:PTDEED|PTD|PUBLICTRUSTEEDEED)$/.test(label)) kind = "Trustee's Deed";
    else if (/^PRD(?:JT|TC)?$/.test(label)) kind = 'Personal Representative Deed';
    else if (
      ![
        'MH',
        'DEED',
        'D',
        'DJT',
        'DTC',
        'GRANTDEED',
        'GD',
        'BARG/SALED',
        'BAR/SD',
        'TAXDEED',
      ].includes(label)
    )
      continue;
    const sale = { ownership_transfer_date: iso };
    const book = /^(\d+)\/(\d+)$/.exec(ref);
    const deed =
      label === 'MH'
        ? null
        : book
          ? { book: book[1], page: book[2] }
          : /^\d+$/.test(ref)
            ? { instrument_number: ref }
            : {};
    if (deed && kind) deed.deed_type = kind;
    // Subdivided accounts inherit predecessor transactions without an allocation or split date.
    // Only the latest sale is considered for price on a parcel with a predecessor.
    if (
      !ambiguous &&
      !bulk &&
      (!previous || previous === 'N/A' || !records.length) &&
      price &&
      numeric(price) > 0 &&
      deed &&
      /^\d+(?:\/\d+)?$/.test(ref)
    )
      sale.purchase_price_amount = numeric(price);
    if (records.length && iso > records.at(-1).sale.ownership_transfer_date)
      throw invalidSourceRecord;
    records.push({ sale, deed: deed && Object.keys(deed).length ? deed : null });
  }
  return records;
}

async function taxes({ $, entity, link }, county) {
  const rows = table(
    $,
    'gdv_TaxInfo',
    'Year|Property Code|Land Actual|Improvements Actual|Total Actual|Total Assessed (School)|Total Assessed (Non-School)|TAC Code|Mill Levy (School)|Mill Levy (Non-School)|Total Mill Levy|Water Assessment|Property Tax & Water',
  );
  if (!rows.length && !county) throw invalidSourceRecord;
  const years = new Map();
  for (const { cells: r } of rows) {
    const year = r[0],
      key = 'tax_' + year;
    if (!/^20\d\d$/.test(year) || years.has(year)) throw invalidSourceRecord;
    const tax = {
      tax_year: +year,
      property_land_amount: numeric(r[2]),
      property_building_amount: numeric(r[3]),
      property_market_value_amount: numeric(r[4]),
      property_assessed_value_amount: numeric(r[6]),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (
      tax.property_land_amount + tax.property_building_amount !==
      tax.property_market_value_amount
    )
      throw invalidSourceRecord;
    if (r[5] !== 'N/A') tax.school_taxable_value_amount = numeric(r[5]);
    // Asterisk denotes an estimate using last year's levy. Water is a separate charge.
    if (!r[12].startsWith('*')) {
      tax.millage_rate = numeric(r[10]);
      tax.yearly_tax_amount = Number((numeric(r[12]) - numeric(r[11])).toFixed(2));
      if (tax.yearly_tax_amount < 0) throw invalidSourceRecord;
    }
    years.set(year, { key, code: r[7] });
    await entity('tax', key, tax);
    await link('property_has_tax', 'property', key);
    if (!county) await link('tax_has_file', key, 'file');
  }
  const agencies = table(
    $,
    'gdv_TaxAgencyList',
    'Year|Agency Name|Agency Abbrev.|TAC Code|Mill Levy|Total (Assessed)|Tax Per Agency',
  );
  for (const [i, { cells: r, row }] of agencies.entries()) {
    if (!r[0] && row.find('#gdv_TaxAgencyList_lbl_TaxTotal').length) continue;
    const y = years.get(r[0]);
    if (!y || !r[1] || y.code !== r[3]) throw Error('Unmatched tax authority');
    const key = (county ? 'tax_jurisdiction_' : 'tax_authority_') + i;
    const category = /^TOWN OF |^CITY OF /.test(r[1])
      ? 'Municipal'
      : /^(MESA COUNTY|COUNTY\b)/.test(r[1])
        ? 'County'
        : /^SCHOOL DIST/.test(r[1])
          ? 'School District'
          : /FIRE PROTECT/.test(r[1])
            ? 'Fire District'
            : /LIBRARY DISTRICT/.test(r[1])
              ? 'Library District'
              : null;
    if (county) {
      await entity('tax_jurisdiction', key, {
        jurisdiction_name: r[1],
        jurisdiction_type: category,
      });
      await link('tax_has_tax_jurisdiction', y.key, key);
    } else {
      await entity('tax_authority', key, {
        authority_name: r[1],
        authority_account_identifier: r[2] || null,
        authority_category: category,
      });
      // Tax allows only one direct authority edge. Keep all agency rows tied to the source.
      if (r[1] === 'MESA COUNTY') {
        await link('tax_has_authority', y.key, key);
        await link('property_has_tax_authority', 'property', key);
      }
    }
  }
}

function party(value) {
  const full = clean(value);
  if (
    !full ||
    /[;&]|\b(?:AND|TRUST|TTEE|TRUSTEE|ESTATE|ET AL|ETAL|UNKNOWN|WITHHELD|REDACTED|OWNER|ASSOCIATION|BANK|COMPANY|SCHOOL|COUNTY|STATE|CITY|FAMILY|ENTERPRISES|INVESTMENTS|PROPERTIES)\b/.test(
      full,
    )
  )
    return;
  if (/\b(?:LLC|INC|CORP|CORPORATION|LP|LLP|LTD)\.?$/.test(full))
    return ['company', { name: full, sunbiz_document_number: null }];
  if (
    !/^[A-Z][A-Z'-]+ [A-Z][A-Z'-]+(?: [A-Z][A-Z'-]*)?(?: JR| SR| II| III| IV)?$/.test(full) ||
    /\b(?:LLC|INC|CORP|CO|LTD|LP|THE|OF|VAN|DE|DEL|LA|MC)\b/.test(full)
  )
    return;
  const names = full.split(' ');
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[names.at(-1)];
  if (suffix) names.pop();
  if (names.length < 2 || names.length > 3) return;
  const [last, first, middle] = names.map((s) =>
    s.toLowerCase().replace(/(^|[-'])[a-z]/g, (x) => x.toUpperCase()),
  );
  return [
    'person',
    {
      first_name: first,
      last_name: last,
      middle_name: middle || null,
      suffix_name: suffix || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ];
}
async function owners({ owners, mailing, a, link, entity }, sale) {
  let mail;
  try {
    mail = address(clean(mailing).replace(/ (?:UNIT|APT|STE) /, ' #'));
    delete mail.county_name;
  } catch {
    /* No normalized owner street for boxes or ambiguous mailing lines. */
  }
  const current = new Set(owners.map(clean).filter(Boolean));
  const parties = new Set(sale && a ? [clean(a.GRANTOR), clean(a.GRANTEE)] : []);
  let n = 0,
    linked = false;
  for (const value of new Set([...current, ...parties])) {
    const parsed = party(value);
    if (!parsed) continue;
    const [type, data] = parsed,
      key = type + '_' + ++n;
    await entity(type, key, data);
    if (current.has(value)) {
      await link(type + '_has_property', key, 'property');
      if (mail) {
        if (!linked) await entity('normalized_address', 'normalized_address_mail', mail);
        linked = true;
        await link(type + '_has_mailing_address', key, 'normalized_address_mail');
      }
    }
    if (parties.has(value)) await link('sales_history_has_' + type, sale, key);
  }
}

function blank(keys) {
  return Object.fromEntries(keys.split(' ').map((k) => [k, null]));
}
async function buildings({ acres, bldgs, entity, link, $, a }) {
  if (Number.isFinite(acres) && acres > 0) {
    await entity('lot', 'lot', {
      ...blank(
        'lot_length_feet lot_width_feet landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
      ),
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    });
    await link('property_has_lot', 'property', 'lot');
  }
  const count = a ? a.TOTNOBLDGS : bldgs.length;
  if (!Number.isInteger(count) || count < 1) return;
  const s = {
    ...blank(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    ),
    number_of_buildings: count,
  };
  const b = count === 1 ? bldgs[0] : null;
  const layouts = [],
    indices = {};
  function add(space_type, size_square_feet, is_finished, is_exterior, fields = {}) {
    const i = (indices[space_type] = (indices[space_type] || 0) + 1);
    layouts.push({
      ...blank(
        'flooring_material_type has_windows window_design_type window_material_type window_treatment_type furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues pool_condition pool_surface_type pool_water_quality',
      ),
      space_type,
      space_type_index: String(i),
      size_square_feet,
      is_finished,
      is_exterior,
      ...fields,
    });
  }
  if (b) {
    if (/^RANCH\b/.test(b.style)) s.architectural_style_type = 'Ranch';
    if (+b.Stories > 0) s.number_of_stories = +b.Stories;
    if (b.Frame === 'WOOD FRAME') s.primary_framing_material = 'Wood Frame';
    s.interior_wall_surface_material_primary =
      { DRYWALL: 'Drywall', PLASTER: 'Plaster' }[b['Interior Wall']] || null;
    s.exterior_wall_material_primary =
      {
        'WOOD SIDING': 'Wood Siding',
        'CEDAR/REDWOOD': 'Wood Siding',
        STUCCO: 'Stucco',
        'VINYL SIDING': 'Vinyl Siding',
        BRICK: 'Brick',
      }[b['Exterior Wall']] || null;
    if (b['Roof Cover'] === 'ASPH/COMP SHNGL') s.roof_material_type = 'Shingle';
    if (b['Roof Structure'] === 'SHED') s.roof_design_type = 'Shed';
    if (+b.area > 0 && Number.isInteger(+b.area))
      add('Living Area', +b.area, true, false, {
        heated_area_sq_ft: +b.area,
        ...(/^(?:1[789]|20)\d{2}$/.test(b.ayb) ? { built_year: +b.ayb } : {}),
      });
    function rooms(n, type) {
      if (Number.isInteger(n) && n > 0 && n <= 100)
        for (let i = 0; i < n; i++) add(type, null, true, false);
    }
    rooms(Number(b.beds), 'Bedroom');
    const bath = clean(b.baths);
    if (/^\d+ (?:BATH|BATHS)$/.test(bath) || /^\d+\.0$/.test(bath))
      rooms(parseInt(bath, 10), 'Full Bathroom');
    if ($) {
      const areas = {};
      $('.subAreas li').each((_, el) => {
        const m = /\(([A-Z]+)\) = ([\d.,]+) sq\.ft\.$/.exec(clean($(el).text()));
        if (!m) return;
        const code = m[1],
          area = numeric(m[2]);
        areas[code] = (areas[code] || 0) + area;
        const spaces = {
          FDG: ['Detached Garage', true, false],
          DUG: ['Detached Garage', false, false],
          UOP: ['Open Porch', false, true],
          FOP: ['Open Porch', true, true],
          UCP: ['Carport', false, true],
        };
        const space = spaces[code];
        if (space) add(space[0], area, space[1], space[2]);
      });
      const upper = (areas.FUS || 0) + (areas.FHS || 0);
      if (upper > 0 && Number.isInteger(upper)) s.finished_upper_story_area = upper;
      if (areas.BAS + upper === Number(b.area) && Number.isInteger(areas.BAS))
        s.finished_base_area = areas.BAS;
      const utility = blank(
        'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
      );
      if (b['Air Conditioning'] === 'CENTRAL AIR') utility.cooling_system_type = 'CentralAir';
      if (b['Heat Fuel'] === 'GAS') utility.heating_system_type = 'Gas';
      if (Object.values(utility).some(Boolean)) {
        await entity('utility', 'utility', utility);
        await link('property_has_utility', 'property', 'utility');
      }
    }
  }
  await entity('structure', 'structure', s);
  await link('property_has_structure', 'property', 'structure');
  for (const [i, item] of layouts.entries()) {
    const key = 'layout_' + i;
    await entity('layout', key, item);
    await link('property_has_layout', 'property', key);
    await link('layout_has_structure', key, 'structure');
  }
}

async function mapPreparedRecord(args) {
  const c = await context(args);
  const { id, link, entity } = c;
  await entity('parcel', 'parcel', { parcel_identifier: id });
  await link('property_has_parcel', 'property', 'parcel');
  await buildings(c);
  await taxes(c, true);
  const rows = transfers(c);
  for (const [i, { sale, deed }] of rows.entries()) {
    const key = 'sales_history_' + i;
    await entity('sales_history', key, sale);
    await link('property_has_sales_history', 'property', key);
    if (deed) {
      await entity('deed', 'deed_' + i, deed);
      await link('sales_history_has_deed', key, 'deed_' + i);
    }
  }
  await owners(c, rows.length ? 'sales_history_0' : null);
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
