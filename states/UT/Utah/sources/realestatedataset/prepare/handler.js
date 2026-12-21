// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one Utah PIN, normalize the situs and omit ambiguous sale amounts.
const url = 'https://realestatedataset.com/data/latest/county=49049.csv';
const header =
  'id,street,unit,city,state,zip,lat,lng,parcel_apn,county_fips,property_type,beds,baths,sqft,lot_sqft,year_built,heating_type,central_air,pool,garage,waterfront,fireplace,basement,last_sold_price,last_sold_date';
const valid = (id) => typeof id === 'string' && /^(?!0{9}$)\d{9}$/.test(id);

// In this release each CSV record occupies one line. Parse quoted commas
// and escaped quotes before comparing the APN, including duplicate rows.
function parse(line) {
  const fields = [];
  const cell = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y;
  for (;;) {
    const m = cell.exec(line);
    if (!m) throw Error('Invalid CSV quoting');
    fields.push(m[1] === undefined ? m[2] : m[1].replaceAll('""', '"'));
    if (!m[3]) break;
  }
  const keys = header.split(',');
  if (fields.length !== keys.length)
    throw Error('Unexpected Utah CSV columns');
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]));
}

// Check the reported locality and ZIP together. Do not backfill from either.
const places = {
  "ALPINE": [
    "84004"
  ],
  "AMERICAN FORK": [
    "84003"
  ],
  "BENJAMIN": [
    "84660"
  ],
  "CEDAR FORT": [
    "84013"
  ],
  "CEDAR HILLS": [
    "84062"
  ],
  "CEDAR VALLEY": [
    "84013"
  ],
  "DRAPER": [
    "84020"
  ],
  "EAGLE MOUNTAIN": [
    "84005"
  ],
  "ELBERTA": [
    "84626"
  ],
  "ELK RIDGE": [
    "84651"
  ],
  "FAIRFIELD": [
    "84013"
  ],
  "GENOLA": [
    "84655"
  ],
  "GOSHEN": [
    "84633"
  ],
  "HIGHLAND": [
    "84003"
  ],
  "LAKE SHORE": [
    "84660"
  ],
  "LEHI": [
    "84043",
    "84048"
  ],
  "LINDON": [
    "84042"
  ],
  "MAPLETON": [
    "84664"
  ],
  "OREM": [
    "84057",
    "84058",
    "84059",
    "84097"
  ],
  "PAYSON": [
    "84651"
  ],
  "PLEASANT GROVE": [
    "84062"
  ],
  "PROVO": [
    "84601",
    "84602",
    "84603",
    "84604",
    "84606"
  ],
  "SALEM": [
    "84653"
  ],
  "SANTAQUIN": [
    "84655"
  ],
  "SARATOGA SPRINGS": [
    "84045"
  ],
  "SPANISH FORK": [
    "84660"
  ],
  "SPRING LAKE": [
    "84651"
  ],
  "SPRINGVILLE": [
    "84663"
  ],
  "SUNDANCE": [
    "84604"
  ],
  "VINEYARD": [
    "84059"
  ],
  "WOODLAND HILLS": [
    "84653"
  ]
};
function supportedPlace(city, zip) {
  return places[city]?.includes(zip);
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  if (
    !valid(id) ||
    csv.length !== 37191680 ||
    !csv.startsWith(header + '\n') ||
    !csv.endsWith('\n')
  )
    throw Error('Missing or changed Utah 2026-12 release');
  let a;
  for (
    let pos = csv.indexOf(id);
    pos !== -1;
    pos = csv.indexOf(id, pos + id.length)
  ) {
    const line = csv.slice(
      csv.lastIndexOf('\n', pos) + 1,
      csv.indexOf('\n', pos),
    );
    const row = parse(line);
    if (row.parcel_apn?.trim() !== id) continue;
    if (a || row.parcel_apn !== id) throw Error('Ambiguous Utah PIN');
    a = row;
  }
  if (
    !a ||
    !/^stp_[a-z0-9]+$/i.test(a.id) ||
    a.county_fips !== '49049' ||
    a.state !== 'UT' ||
    ![
      'single_family',
      'townhouse',
      'multi_family',
      'manufactured',
      'apartment',
      'condo',
      'land',
    ].includes(a.property_type) ||
    !supportedPlace(clean(a.city), a.zip)
  )
    throw Error('Missing or conflicting Utah property');
  for (const k of [
    'lat',
    'lng',
    'lot_sqft',
    'sqft',
    'year_built',
    'last_sold_price',
  ]) {
    if (a[k] === null) continue;
    if (
      !(/^(?:lat|lng)$/.test(k) ? /^-?\d+(?:\.\d+)?$/ : /^[1-9]\d*$/).test(a[k])
    )
      throw Error('Invalid ' + k);
    a[k] = Number(a[k]);
    if (!Number.isFinite(a[k]) || Math.abs(a[k]) > Number.MAX_SAFE_INTEGER)
      throw Error('Invalid ' + k);
  }
  if (!(a.lat > 39.75 && a.lat < 40.65 && a.lng > -112.3 && a.lng < -111.0))
    throw Error('Inconsistent Utah coordinates');
  const d = a.last_sold_date;
  if (d === null && a.last_sold_price === null) return a;
  if (
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    d < '1800-01-01' ||
    ['1899-12-30', '1900-01-01', '1970-01-01'].includes(d) ||
    d > '2026-06-03' ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw Error('Missing or invalid last sale');
  // The last two columns are integer USD and ISO date. Even a duplicate
  // without a PIN can indicate that the consideration is shared.
  if (a.last_sold_price !== null) {
    const pair = ',' + a.last_sold_price + ',' + d + '\n';
    const first = csv.indexOf(pair);
    if (first < 0 || csv.indexOf(pair, first + 1) >= 0)
      a.last_sold_price = null;
  }
  return a;
}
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
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
    .replace(/\b(NORTH|SOUTH|EAST|WEST)$/, word => word[0]);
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
  if (['condo', 'apartment'].includes(a.property_type) && !unit && !inline)
    throw Error('Condo unit missing');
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
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    !valid(id) ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a Utah parcel_id string is accepted');
  const r = await tools.http.get(url);
  if (
    !(
      r.status === 200 ||
      (r.status === 206 &&
        r.headers['content-range'] === 'bytes 0-37191679/37191680')
    ) ||
    r.headers.etag !== '"c14f99b0cb88f43822b0fab6ac2a5def"' ||
    r.type !== 'text/csv' ||
    r.body.length !== 37191680
  )
    throw Error('Incomplete county snapshot, HTTP ' + r.status);
  const a = select(r.text(), id);
  siteOf(a);
  // The PIN labels the selector only. Save the entire publisher response.
  await tools.capture.save('parcel-' + id.toLowerCase(), r);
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
