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

const layer =
  'https://mcgis.mesacounty.us/arcgis/rest/services/maps/ParcelOnly4Query/MapServer/0/query';
function select(data, id) {
  const a = data.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.PARCEL_NUM !== id ||
    a.PARCELNUM !== id.replaceAll('-', '') ||
    !/^R\d{6,}$/.test(a.ACCOUNTNO)
  )
    throw invalidSourceRecord;
  const site = address(
    clean(a.LOCATION) +
      ', ' +
      clean(a.SITUS_CITY) +
      ', ' +
      clean(a.SITUS_STATE) +
      ' ' +
      clean(a.SITUS_ZIP),
  );
  for (const [k, v] of Object.entries({
    STRNUMBER: site.street_number,
    STRDIR: site.street_pre_directional_text,
    STRNAME: site.street_name,
    STRMODE: site.street_suffix_type,
    STRUNIT: site.unit_identifier,
  })) {
    if (clean(a[k]) !== clean(v).toUpperCase()) throw Error('Conflicting Mesa situs ' + k);
  }
  return { a, site };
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
  if (data.a.TOTNOBLDGS > 0) prop.build_status = 'Improved';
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
  const q = request.multiValueQueryString;
  const id = /^PARCEL_NUM='([^']+)'$/.exec(q?.where?.[0])?.[1];
  if (
    name !== 'parcel' ||
    request.url !== layer ||
    q?.where?.length !== 1 ||
    Object.keys(q).length !== 5 ||
    q.outFields?.join() !== '*' ||
    q.returnGeometry?.join() !== 'true' ||
    q.outSR?.join() !== '4326' ||
    q.f?.join() !== 'json'
  )
    throw invalidSourceRecord;
  const data = JSON.parse(body);
  const { a, site } = select(data, id);
  const rings = data.features[0].geometry?.rings;
  if (data.spatialReference?.wkid !== 4326 || !rings?.length) throw invalidSourceRecord;
  // A single polygon cannot represent holes or disjoint pieces.
  let polygon;
  if (rings.length === 1) {
    const ring = rings[0];
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw invalidSourceRecord;
    polygon = ring.map(([longitude, latitude]) => {
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < 38 ||
        latitude > 40 ||
        longitude < -110 ||
        longitude > -107
      )
        throw invalidSourceRecord;
      return { latitude, longitude };
    });
  }
  const bldgs = [];
  if (a.TOTNOBLDGS === 1)
    bldgs.push({
      units: a.TOTNOUNITS,
      ayb: a.AYB1ST,
      eyb: a.EFFYRBLT1ST,
      area: a.TOTHTSQF,
      beds: a.BDRMS1ST,
      baths: a.BTHS1ST,
      style: a.ARCH1ST,
    });
  const url =
    layer +
    '?where=' +
    encodeURIComponent(q.where[0]).replaceAll("'", '%27') +
    '&outFields=%2A&returnGeometry=true&outSR=4326&f=json';
  // LEGAL is capped by the service, and LOT/BLOCK are parcel segments, not plat identifiers.
  const legal = clean(a.LEGAL).length >= 254 ? '' : clean(a.LEGAL);
  return {
    a,
    site,
    id,
    usage: a.PROPTYPE,
    legal,
    url,
    bldgs,
    zoning: clean(a.ZONING),
    polygon,
    acres: a.Acres,
    owners: [a.OWNER, a.JTOWNER],
    mailing: [a.MAILING, a.MAILING_CITY, a.MAILING_ST + ' ' + a.MAILING_ZIP].join(', '),
  };
}

function transfers({ a }) {
  if (a.SDATE == null) return [];
  if (
    !Number.isSafeInteger(a.SDATE) ||
    a.SDATE === 0 ||
    a.SDATE < Date.UTC(1800, 0, 1) ||
    a.SDATE === Date.UTC(1899, 11, 30) ||
    a.SDATE % 86400000 !== 0
  )
    throw invalidSourceRecord;
  const sale = { ownership_transfer_date: new Date(a.SDATE).toISOString().slice(0, 10) };
  const ref = clean(a.SRECPT);
  const book = /^(\d+)\/(\d+)$/.exec(ref);
  const deed = book
    ? { book: book[1], page: book[2] }
    : /^(?!0+$)\d+$/.test(ref)
      ? { instrument_number: ref }
      : null;
  // Never use the time-adjusted sale or infer allocation from an associated parcel.
  if (
    a.SPRICE > 0 &&
    deed &&
    !clean(a.ASSOCPAR) &&
    /^Q(?:V|F)?$/.test(a.SQUAL) &&
    !/(?:MULTI|BULK|PACKAGE|INCL.*PARCEL)/i.test(clean(a.LEGAL))
  )
    sale.purchase_price_amount = numeric(a.SPRICE);
  return [{ sale, deed }];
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
async function buildings({ acres, bldgs, entity, link, a }) {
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
  const count = a.TOTNOBLDGS;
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
  if (c.polygon) {
    await entity('geometry', 'geometry', { polygon: c.polygon });
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  await buildings(c);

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
