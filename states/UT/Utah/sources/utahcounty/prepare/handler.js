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
    throw Error('Missing, conflicting or unsupported address');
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
    throw Error('Unsupported Utah situs');
  const line = clean(a.street)
    .replace(/\.(?= |$)/g, '')
    .replace(/\b(NORTH|SOUTH|EAST|WEST)$/, (word) => word[0]);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw Error('Conflicting site units');
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw Error('Ambiguous site unit');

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
    throw Error('Wrong appraisal parcel');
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
    if (!site.unit_identifier) throw Error('Missing condominium unit');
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
      throw Error('Unverified built year');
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
async function acquireParcel({ input, params, tools }) {
  if (
    !valid(input?.parcel_id) ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id is accepted');
  await read(input.parcel_id, async (name, req) => {
    const r = await tools.http.request(req);
    if (r.status !== 200 || r.type !== 'text/html')
      throw Error('Land records HTTP ' + r.status);
    await tools.capture.save(name, r);
    return r.text();
  });
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
