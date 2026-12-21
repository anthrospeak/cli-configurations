const places = {
  ALPINE: true,
  'AMERICAN FORK': true,
  BENJAMIN: true,
  'CEDAR FORT': true,
  'CEDAR HILLS': true,
  'CEDAR VALLEY': true,
  DRAPER: true,
  'EAGLE MOUNTAIN': true,
  ELBERTA: true,
  'ELK RIDGE': true,
  FAIRFIELD: true,
  GENOLA: true,
  GOSHEN: true,
  HIGHLAND: true,
  'LAKE SHORE': true,
  LEHI: true,
  LINDON: true,
  MAPLETON: true,
  OREM: true,
  PAYSON: true,
  'PLEASANT GROVE': true,
  PROVO: true,
  SALEM: true,
  SANTAQUIN: true,
  'SARATOGA SPRINGS': true,
  'SPANISH FORK': true,
  'SPRING LAKE': true,
  SPRINGVILLE: true,
  SUNDANCE: true,
  VINEYARD: true,
  'WOODLAND HILLS': true,
};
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
  if (
    typeof a.street !== 'string' ||
    typeof a.city !== 'string' ||
    !Object.hasOwn(places, clean(a.city))
  )
    throw invalidSourceRecord;
  const line = clean(a.street)
    .replace(/\.(?= |$)/g, '')
    .replace(/\b(NORTH|SOUTH|EAST|WEST)$/, (word) => word[0]);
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
    county_name: 'Utah',
  };
}

function text(html) {
  return html
    .replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
function one(s, re) {
  const matches = [...s.matchAll(re)];
  if (matches.length !== 1) throw Error('Missing or repeated ' + re.source);
  return matches[0][1];
}
function situs(value) {
  const parts = value.trim().split(/\s+-\s+/);
  if (parts.length !== 2) throw Error('Missing or ambiguous property address');
  return siteOf({ street: parts[0], city: parts[1] });
}
const base = 'https://www.utahcounty.gov/landrecords/';
const serial = (id) =>
  id.slice(0, 2) + ':' + id.slice(2, 5) + ':' + id.slice(5);
const valid = (id) => typeof id === 'string' && /^(?!000000000)\d{9}$/.test(id);
const request = (page, query) => ({
  method: 'GET',
  url: base + page + '.asp',
  multiValueQueryString: Object.fromEntries(
    Object.entries(query).map(([k, v]) => [k, [String(v)]]),
  ),
});
async function read(id, get) {
  const html = await get(
    'appraisal',
    request('AppraisalInfo', { avParcelId: id }),
  );
  const s = text(html);
  if (
    one(s, /Property Information Parcel: (\d+) Tax Year:/g) !==
    id.replace(/^0+/, '')
  )
    throw invalidSourceRecord;
  const site = situs(one(s, /\bAddress: (.*?) Owner:/g));
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const type = one(s, /Property Type: (.*?) Land Size Acres:/g);
  if (/^111 - SINGLE FAMILY RES\b/i.test(type))
    property.property_type = 'SingleFamily';
  else if (/CONDO/i.test(type)) {
    if (!site.unit_identifier) throw invalidSourceRecord;
    property.property_type = 'Condominium';
  }
  const usage = one(s, /Primary Use: (.*?) Property Type:/g);
  if (
    ['RESIDENTIAL', 'COMMERCIAL', 'INDUSTRIAL', 'AGRICULTURAL'].includes(usage)
  )
    property.property_usage_type = usage[0] + usage.slice(1).toLowerCase();
  const acres = Number(one(s, /Land Size Acres: ([\d.]+)/g));
  const sqft = Number(
    one(s, /Land Size Sq Ft\.: ([\d,]+)/g).replaceAll(',', ''),
  );
  if (!(acres > 0 && Number.isSafeInteger(sqft) && sqft > 0))
    throw Error('Invalid lot size');
  const houses = s
    .split('Improvement Number:')
    .slice(1)
    .filter((row) =>
      /Improvement Type: Single Family Residential\b/i.test(row),
    );
  const structure = {};
  if (houses.length === 1 && property.property_type === 'SingleFamily') {
    const house = houses[0];
    const year = Number(one(house, /Year Built: (\d+)\b/g));
    if (year < 1800 || year > Number(one(s, /Tax Year: (\d{4})\b/g)))
      throw invalidSourceRecord;
    property.property_structure_built_year = year;
    const units = /Number of Units: (\d+)/.exec(house)?.[1];
    if (units && Number(units) > 0) property.number_of_units = Number(units);
    const floor = /Residential: (One|Two|Three) Story\b/i.exec(house)?.[1];
    if (floor)
      structure.number_of_stories =
        ['ONE', 'TWO', 'THREE'].indexOf(floor.toUpperCase()) + 1;
    const baseArea = Number(
      one(house, /Bsmt Sq Ft: ([\d,]+)/g).replaceAll(',', ''),
    );
    const finished = Number(
      one(house, /Bsmt Sq Ft Finished: ([\d,]+)/g).replaceAll(',', ''),
    );
    if (
      !Number.isSafeInteger(baseArea) ||
      !Number.isSafeInteger(finished) ||
      finished > baseArea
    )
      throw Error('Conflicting basement areas');
    structure.finished_basement_area = finished;
    structure.unfinished_basement_area = baseArea - finished;
    const wall =
      /Exterior Wall: (Brick|Stucco|Wood Siding|Vinyl Siding|Metal Siding|Concrete Block) Year Built:/.exec(
        house,
      )?.[1];
    if (wall) structure.exterior_wall_material_primary = wall;
  }
  return { site, property, structure, acres, sqft };
}
async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures;
  const id = caps[0]?.request?.multiValueQueryString?.['avParcelId']?.[0];
  if (!valid(id)) throw invalidSourceRecord;
  const seen = new Set();
  const result = await read(id, async (name, req) => {
    const c = caps.find((x) => x.name === name),
      r = c?.request,
      q = r?.multiValueQueryString;
    const expected = req.multiValueQueryString;
    if (
      !c ||
      seen.has(name) ||
      c.type !== 'html' ||
      c.path !== 'captures/' + name + '.html' ||
      r?.method !== 'GET' ||
      r.url !== req.url ||
      Object.keys(r).length !== 3 ||
      Object.keys(q || {}).length !== Object.keys(expected).length ||
      Object.keys(expected).some(
        (k) => q[k]?.length !== 1 || q[k][0] !== expected[k][0],
      )
    )
      throw invalidSourceRecord;
    seen.add(name);
    return ctx.readCapture(name);
  });
  if (seen.size !== caps.length) throw Error('Unexpected additional capture');
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: [type, from, to].join('_') });
  async function entity(type, value, source, index = '') {
    const name = type + index;
    await ctx.writeJson(name, value);
    await link(
      type + '_has_source_http_request',
      name,
      'source_http_request_' + source,
    );
    return name;
  }
  for (const c of caps) {
    const name = 'source_http_request_' + c.name;
    const doc = ctx.input.capture_documents?.[c.name];
    if (!doc) throw Error('Embedded evidence missing');
    await ctx.writeJson(name, c.request);
    await link('source_http_request_has_source_document', name, doc);
  }
  const src = 'appraisal';
  await entity('property', result.property, src);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', result.site, src),
  );
  await link(
    'property_has_location',
    'property',
    await entity(
      'location',
      {
        latitude: null,
        longitude: null,
        lot: null,
        block: null,
        section: null,
        range: null,
        township: null,
      },
      src,
    ),
  );
  for (const c of caps) {
    const r = c.request;
    const original_url =
      r.url +
      '?' +
      Object.entries(r.multiValueQueryString)
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
        .join('&');
    await link(
      'property_has_file',
      'property',
      await entity(
        'file',
        { name: 'Utah County ' + c.name + ' ' + id, original_url },
        c.name,
        '_' + c.name,
      ),
    );
  }
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: id }, src),
  );
  await link(
    'property_has_lot',
    'property',
    await entity(
      'lot',
      {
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
        lot_area_sqft: result.sqft,
        lot_size_acre: result.acres,
      },
      src,
    ),
  );
  if (Object.keys(result.structure).length)
    await link(
      'property_has_structure',
      'property',
      await entity(
        'structure',
        {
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
          ...result.structure,
        },
        src,
      ),
    );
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
