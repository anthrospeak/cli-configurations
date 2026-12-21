// George Lawrence, RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one San Patricio APN, normalize the situs and map the reported date without pricing.
const url = 'https://realestatedataset.com/data/latest/county=48409.csv';
const header =
  'id,street,unit,city,state,zip,lat,lng,parcel_apn,county_fips,property_type,beds,baths,sqft,lot_sqft,year_built,heating_type,central_air,pool,garage,waterfront,fireplace,basement,last_sold_price,last_sold_date';
const valid = (id) =>
  typeof id === 'string' && /^(?!0+$)(?:\d{4,7}|\d{15}(?:\d{3})?)$/.test(id);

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
    throw Error('Unexpected San Patricio CSV columns');
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]));
}

// Check the reported locality and ZIP together. Do not backfill from either.
function supportedPlace(city, zip) {
  const places = {
    PORTLAND: ['78374'], SINTON: ['78387'], TAFT: ['78390'], MATHIS: ['78368'],
    INGLESIDE: ['78362'], 'ARANSAS PASS': ['78336'], GREGORY: ['78359'],
    ODEM: ['78370'], EDROY: ['78352'], 'LAKE CITY': ['78368'], 'INGLESIDE ON THE BAY': ['78362'],
  };
  return Object.hasOwn(places, city) && places[city].includes(zip);
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  if (
    !valid(id) ||
    csv.length !== 4649703 ||
    !csv.startsWith(header + '\n') ||
    !csv.endsWith('\n')
  )
    throw Error('Missing or changed San Patricio 2026-12 release');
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
    pos = csv.indexOf('\n', pos) - id.length + 1;
    if (a || row.parcel_apn !== id) throw Error('Ambiguous San Patricio APN');
    a = row;
  }
  if (
    !a ||
    !/^stp_[a-z0-9]+$/i.test(a.id) ||
    a.county_fips !== '48409' ||
    a.state !== 'TX' ||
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
    throw Error('Missing or conflicting San Patricio property');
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
  if (!(a.lat > 27.7 && a.lat < 28.3 && a.lng > -98 && a.lng < -97))
    throw Error('Inconsistent San Patricio coordinates');
  const d = a.last_sold_date;
  if (d === null && a.last_sold_price === null) return a;
  if (
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    d <= '1900-01-01' ||
    d === '1970-01-01' ||
    d > '2026-06-03' ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw Error('Missing or invalid last sale');
  // No San Patricio prices were published in this release.
  if (a.last_sold_price !== null) throw Error('Unexpected sale consideration');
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
function address(number, pre, name, type, post, unit, city, zip, state = 'TX') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) || /^\d+ /.test(name) ||
    /\b(?:UNAVAILABLE|REDACTED|UNASSIGNED|TBD|UNKNOWN|MISSING|TEST|NONE|NULL)\b/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:TX |US )?(?:HWY|HIGHWAY|ROUTE|FM|CR|COUNTY ROAD) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:TX |US )?(?:HWY|HIGHWAY|ROUTE|FM|CR|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '');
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
  if (a.property_type === 'condo' && !unit && !inline)
    throw Error('Condo unit missing');
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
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
    county_name: 'San Patricio',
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
    throw Error('Only a San Patricio parcel_id string is accepted');
  const r = await tools.http.get(url);
  if (
    !(
      r.status === 200 ||
      (r.status === 206 &&
        r.headers['content-range'] === 'bytes 0-4649702/4649703')
    ) ||
    r.headers.etag !== '"bdb57825a2d05cecfc431e0f67012719"' ||
    r.type !== 'text/csv' ||
    r.body.length !== 4649703
  )
    throw Error('Incomplete county snapshot, HTTP ' + r.status);
  const a = select(r.text(), id);
  siteOf(a);
  // The APN labels the selector only. Save the entire publisher response.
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
