const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const pin = (value) =>
  typeof value === 'string' && /^[1-9]\d{8}[A-Z0-9 ]{6}\d{7}$/.test(value);
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(raw, town = '') {
  const line = clean(raw).toUpperCase();
  const city = clean(town).toUpperCase();
  const bad =
    /\b(?:UNASSIGNED|UNNAMED|UNADDRESSED|UNKNOWN|UNAVAILABLE|NONE|NULL|TBD|UNDEFINED|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|NO STREET|MULTIPLE|VARIOUS|PENDING|VACANT|TEST|PO BOX|P O BOX|N A|NA|UNK|REDACTED|X+)\b/;
  check(
    !bad.test((line + ' ' + city).replaceAll('.', '')) &&
      (!city || /^[A-Z][A-Z '-]+$/.test(city)),
    'Invalid situs',
  );
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = line.match(marker)?.[1] || null;
  const parts = line.replace(marker, '').split(' ');
  const number = parts.shift();
  const direction = (x) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[x] ||
    (/^(?:N|S|E|W|NE|SE|NW|SW)$/.test(x) ? x : null);
  const post = parts.length > 1 ? direction(parts.at(-1)) : null;
  if (post) parts.pop();
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pass Pkwy Pl Pt Rd Rdg Run St Ter Trce Trl Way Xing'.split(
      ' ',
    );
  const last = parts.at(-1);
  const suffix =
    parts.length > 1 &&
    (types.find((t) => t.toUpperCase() === last) ||
      {
        ROAD: 'Rd',
        DRIVE: 'Dr',
        LANE: 'Ln',
        COVE: 'Cv',
        STREET: 'St',
        COURT: 'Ct',
        CIRCLE: 'Cir',
        AVENUE: 'Ave',
      }[last]);
  if (suffix) parts.pop();
  const pre = parts.length > 1 ? direction(parts[0]) : null;
  if (pre) parts.shift();
  // A possessive ending in 'S otherwise looks like a cardinal in the normalized schema.
  const name = parts.join(' ').replace(/([A-Z])'S\b/g, '$1S');
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^9{5}/.test(number) &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:LOT|UNIT|APT|STE|SUITE|BLDG|TRLR|BOX|PARCEL|N|S|E|W|NW|NE|SW|SE)\b/.test(
        name,
      ) &&
      !/^(?:0+|UNIT|APT|SUITE|STE)$/.test(unit) &&
      (!/ \d+[A-Z]?$/.test(name) ||
        /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) \d+[A-Z]?$/.test(name)),
    'Missing or ambiguous property street/unit',
  );
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: city || null,
    county_name: 'DeSoto',
    state_code: 'MS',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number:
      /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}
// DeSoto public Real Property Appraisal. LRLOC* are the displayed property
// address. LRMADD and LINCOF are owner contact fields, never situs.
const url = 'https://inq.dsmgov.com/prontotax';
const selector = (q) => q?.parcel_number?.[0];
const text = (x) => clean(String(x ?? '').replace(/<\/?br\s*\/?>/gi, ' '));
async function read(id, get) {
  const client = { client_id: '11885', system: 'applications' };
  const app = { ...client, pgm: 'RealPropertyAppraisal', parcel_number: id };
  const root = await get('record', { ...app, action: 'getRec' });
  const a = root.data;
  check(
    root.success === true && a?.RECTYPE === 'R' && a.LRSTID === id,
    'Missing or conflicting appraisal',
  );
  check(
    typeof a.LRLOCN === 'string' &&
      /^\d+[A-Z]?$/.test(a.LRLOCN.trim()) &&
      typeof a.LRLOCS === 'string' &&
      typeof a.LRLOCC === 'string',
    'Incomplete situs fields',
  );
  const address = site(a.LRLOCN + ' ' + a.LRLOCS, a.LRLOCC);
  const legal = text(a.LRDESC);
  const lot = legal.match(/\bLOT (\d+[A-Z]?)$/i)?.[1] || null;
  const location = {
    section: clean(a.LRSECT) || null,
    township: clean(a.LRTWN) || null,
    range: clean(a.LRRNGE) || null,
    lot,
    block: null,
  };
  const uses = [a.LRUSE1, a.LRUSE2].filter((x) => x && x !== '0 -');
  const single =
    uses.length &&
    uses.every((x) =>
      /^111[01] - ONE FAMILY UNIT(?:-OWNER OCCUPIED)?$/.test(x),
    );
  const property = {
    parcel_identifier: id,
    property_type: single ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: legal || null,
    subdivision: clean(a.SBNAME) || null,
  };
  if (single)
    Object.assign(property, {
      number_of_units: 1,
      property_usage_type: 'Residential',
    });
  const out = { property, address, location, sources: ['record'] };
  const history = await get('deeds', { ...app, action: 'getDeeds' });
  check(
    history.success === true &&
      Array.isArray(history.recs) &&
      history.totalCount === history.recs.length,
    'Incomplete deed history',
  );
  // The deed grid omits the PIN. Require its references to agree with
  // the deed slots on this PIN's own appraisal before accepting it.
  const refs = [];
  for (let i = 1; i <= 6; i++) {
    const date = a[i === 1 ? 'LRDDDT' : 'LRDDT' + i],
      book = clean(a[i === 1 ? 'LRDDBK' : 'LRDBK' + i]),
      page = clean(a[i === 1 ? 'LRDDPG' : 'LRDPG' + i]);
    if (date === '0' && !book && !page) continue;
    check(
      /^\d{8}$/.test(date) &&
        date > '19000101' &&
        date < '21000101' &&
        book &&
        page,
      'Incomplete deed slot',
    );
    refs.push([date, book, page].join('/'));
  }
  out.deeds = history.recs.map((d) => {
    const date = d.DHDDDT,
      book = clean(d.DHDDBK),
      page = clean(d.DHDDPG);
    check(
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        new Date(date).toISOString().slice(0, 10) === date &&
        !clean(d.LRDLT) &&
        (!d.LRSTID || d.LRSTID === id),
      'Invalid deed entry',
    );
    const i = refs.indexOf([date.replaceAll('-', ''), book, page].join('/'));
    check(i >= 0, 'Deed inconsistent with parcel');
    refs.splice(i, 1);
    return { date, book, page };
  });
  check(!refs.length, 'Missing deed history');
  const buildings = await get('buildings', { ...app, action: 'getBuildings' });
  const land = await get('land', { ...app, action: 'getLand' });
  for (const [j, k] of [
    [buildings, 'ILKEY'],
    [land, 'LRSTID'],
  ]) {
    check(
      j.success === true &&
        Array.isArray(j.recs) &&
        j.recs.length === j.totalCount &&
        j.recs.every((r) => r[k] === id),
      'Incomplete or conflicting appraisal details',
    );
  }
  check(
    new Set(buildings.recs.map((r) => r['IIMP#'])).size ===
      buildings.totalCount,
    'Duplicate improvement',
  );
  const homes = buildings.recs.filter(
    (b) => b.ITYPE === 'RES' && b.IBTYP === 'RESIDENTIAL',
  );
  if (homes.length === 1 && /^[12]\d{3}$/.test(homes[0].IYRBLT)) {
    property.property_structure_built_year = Number(homes[0].IYRBLT);
    if (Number(homes[0].IAPVAL) > 0) property.build_status = 'Improved';
    out.sources.push('buildings');
  }
  if (homes.length === 1) {
    if (!out.sources.includes('buildings')) out.sources.push('buildings');
    property.property_usage_type = 'Residential';
    if (/^SINGLE FAMILY\b/.test(homes[0].IDESC))
      property.property_type = 'SingleFamily';
    if (!single && property.property_type === 'LandParcel')
      property.property_type = 'Building';
  }
  check(
    homes.length <= 1,
    'Multiple residential structures cannot share one structure link',
  );
  out.homes = homes;
  const areas = land.recs.map((r) => Number(r.UNCULT) + Number(r.CULT));
  if (areas.length && areas.every((n) => Number.isFinite(n) && n > 0)) {
    out.acres = Number(areas.reduce((a, b) => a + b, 0).toFixed(6));
    out.landSource = 'land';
  }
  return out;
}
async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures;
  const q = caps[0]?.request?.multiValueQueryString;
  const id = selector(q);
  check(pin(id), 'Missing direct parcel query');
  const keys = new Map();
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const data = await read(id, async (name, fields) => {
    const c = caps.find((x) => x.name === name),
      r = c?.request,
      p = r?.multiValueQueryString;
    check(
      !keys.has(name) &&
        r?.method === 'GET' &&
        r.url === url &&
        r.body == null &&
        p &&
        Object.keys(p).length === Object.keys(fields).length &&
        Object.entries(fields).every(
          ([k, v]) =>
            Array.isArray(p[k]) && p[k].length === 1 && p[k][0] === String(v),
        ),
      'Unexpected query for ' + name,
    );
    const doc = ctx.input.capture_documents?.[name];
    check(doc, 'Missing embedded ' + name);
    const req = 'source_http_request_' + name;
    keys.set(name, req);
    await ctx.writeJson(req, r);
    await link('source_http_request_has_source_document', req, doc);
    return JSON.parse(ctx.readCaptureBytes(name).toString());
  });
  check(keys.size === caps.length, 'Unexpected captures');
  async function entity(type, fields, source = 'record', index = '') {
    const name = type + index;
    await ctx.writeJson(name, fields);
    for (const s of [].concat(source))
      await link(type + '_has_source_http_request', name, keys.get(s));
    return name;
  }
  const attach = async (type, fields, source, index) =>
    link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      await entity(type, fields, source, index),
    );
  await entity('property', data.property, data.sources);
  await attach('normalized_address', data.address);
  await attach('location', data.location);
  await attach('parcel', { parcel_identifier: id });
  if (data.acres > 0) {
    await attach(
      'lot',
      {
        lot_type: null,
        lot_length_feet: null,
        lot_width_feet: null,
        lot_area_sqft: Math.round(data.acres * 43560),
        lot_size_acre: data.acres,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      data.landSource,
    );
  }
  for (const [i, b] of data.homes.entries()) {
    const structure = Object.fromEntries(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'
        .split(' ')
        .map((k) => [k, null]),
    );
    if (b.IEXTW === 'BRICK VENEER' && b.IEXTR === '100%')
      structure.exterior_wall_material_primary = 'Brick';
    if (b.IINFN === 'DRYWALL' && b.IINFR === '100%')
      structure.interior_wall_surface_material_primary = 'Drywall';
    if (/^SHINGLE\b/.test(b.IRFMT) && b.IRFMR === '100%')
      structure.roof_material_type = 'Shingle';
    const roof = text(b.IRFTP).split(' ');
    if (
      roof.every((v) =>
        ['GABLE', 'HIP', 'MANSARD', 'FLAT', 'SHED', 'GAMBREL'].includes(v),
      )
    )
      structure.roof_design_type =
        roof.length > 1
          ? 'Combination'
          : roof[0][0] + roof[0].slice(1).toLowerCase();
    const floors = b.IFLOR.split(/<\/?br\s*\/?>/gi).map(clean),
      shares = b.IFLRT.split(/<\/?br\s*\/?>/gi).map((x) =>
        Number(x.replace('%', '')),
      );
    const carpet = floors.indexOf('CPT. & U.');
    if (
      carpet >= 0 &&
      shares.length === floors.length &&
      shares.reduce((a, b) => a + b, 0) === 100 &&
      shares.every((p, i) => i === carpet || p < shares[carpet])
    )
      structure.flooring_material_primary = 'Carpet';
    if (Object.values(structure).some(Boolean))
      await attach('structure', structure, 'buildings', '_' + i);
  }
  const dates = new Map();
  for (const d of data.deeds) {
    if (!dates.has(d.date)) {
      const name = await entity(
        'sales_history',
        { ownership_transfer_date: d.date },
        ['record', 'deeds'],
        '_' + dates.size,
      );
      await link('property_has_sales_history', 'property', name);
      dates.set(d.date, name);
    }

    const ref = await entity(
      'deed',
      { book: d.book, page: d.page },
      ['record', 'deeds'],
      '_' + data.deeds.indexOf(d),
    );
    await link('sales_history_has_deed', dates.get(d.date), ref);
  }
}




async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
