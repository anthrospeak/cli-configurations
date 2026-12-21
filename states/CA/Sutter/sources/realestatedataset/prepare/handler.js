// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one Sutter APN, normalize the situs and omit ambiguous sale amounts.
const url = 'https://realestatedataset.com/data/latest/county=06101.csv'
const header =
  'id,street,unit,city,state,zip,lat,lng,parcel_apn,county_fips,property_type,beds,baths,sqft,lot_sqft,year_built,heating_type,central_air,pool,garage,waterfront,fireplace,basement,last_sold_price,last_sold_date'
const valid = (id) => typeof id === 'string' && /^(?!0{12}|9{12})\d{12}$/.test(id)

// In this release each CSV record occupies one line. Parse quoted commas
// and escaped quotes before comparing the APN, including duplicate rows.
function parse(line) {
  const fields = []
  const cell = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y
  for (;;) {
    const m = cell.exec(line)
    if (!m) throw Error('Invalid CSV quoting')
    fields.push(m[1] === undefined ? m[2] : m[1].replaceAll('""', '"'))
    if (!m[3]) break
  }
  const keys = header.split(',')
  if (fields.length !== keys.length) throw Error('Unexpected Sutter CSV columns')
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]))
}

// Check the reported locality and ZIP together. Do not backfill from either.

function supportedPlace(city, zip) {
  const zips = {
    'YUBA CITY': ['95991', '95993'],
    'LIVE OAK': ['95953'],
    SUTTER: ['95982'],
    MERIDIAN: ['95957'],
    'RIO OSO': ['95674'],
    NICOLAUS: ['95659'],
    'PLEASANT GROVE': ['95668'],
    'KNIGHTS LANDING': ['95645'],
    ROBBINS: ['95676'],
    ELVERTA: ['95626'],
    SACRAMENTO: ['95837'],
    TROWBRIDGE: ['95659'],
    WHEATLAND: ['95692'],
    GRIDLEY: ['95948'],
    'EAST NICOLAUS': ['95659'],
  }
  return Object.hasOwn(zips, clean(city)) && zips[clean(city)].includes(zip)
}
function site(a) {
  if (
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    a.lat < 38.72 ||
    a.lat > 39.32 ||
    a.lng < -121.96 ||
    a.lng > -121.37
  )
    throw Error('Inconsistent coordinates')
  const parts = street(a.street, a.unit)
  if (a.property_type === 'condo' && !parts.unit_identifier) throw Error('Missing condo unit')
  return address(parts, clean(a.city), a.zip)
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  // One nonbreaking space accounts for the extra UTF-8 byte.
  if (!valid(id) || csv.length !== 4730089 || !csv.startsWith(header + '\n') || !csv.endsWith('\n'))
    throw Error('Missing or changed Sutter 2026-12 release')
  let a
  for (let pos = csv.indexOf(id); pos !== -1; pos = csv.indexOf(id, pos + id.length)) {
    const line = csv.slice(csv.lastIndexOf('\n', pos) + 1, csv.indexOf('\n', pos))
    const row = parse(line)
    if (row.parcel_apn?.trim() !== id) continue
    if (a || row.parcel_apn !== id) throw Error('Ambiguous Sutter APN')
    a = row
  }
  if (
    !a ||
    !/^stp_[a-z0-9]+$/i.test(a.id) ||
    a.county_fips !== '06101' ||
    a.state !== 'CA' ||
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
    throw Error('Missing or conflicting Sutter property')
  for (const k of ['lat', 'lng', 'lot_sqft', 'sqft', 'year_built', 'last_sold_price']) {
    if (a[k] === null) continue
    if (!(/^(?:lat|lng)$/.test(k) ? /^-?\d+(?:\.\d+)?$/ : /^[1-9]\d*$/).test(a[k]))
      throw Error('Invalid ' + k)
    a[k] = Number(a[k])
    if (!Number.isFinite(a[k]) || Math.abs(a[k]) > Number.MAX_SAFE_INTEGER)
      throw Error('Invalid ' + k)
  }
  const d = a.last_sold_date
  if (d === null && a.last_sold_price === null) return a
  if (
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    d < '1800-01-01' ||
    ['1899-12-30', '1900-01-01'].includes(d) ||
    d > '2026-06-03' ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw Error('Missing or invalid last sale')
  // The last two columns are integer USD and ISO date. Even a duplicate
  // without an APN can indicate that the consideration is shared.
  if (a.last_sold_price !== null) {
    const pair = ',' + a.last_sold_price + ',' + d + '\n'
    const first = csv.indexOf(pair)
    if (first < 0 || csv.indexOf(pair, first + 1) >= 0) a.last_sold_price = null
  }
  return a
}

const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|INVALID|WITHHELD|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/
function street(text, separateUnit) {
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)?.[1],
    separate = clean(separateUnit)
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate)
  )
    throw Error('Ambiguous unit')
  const unit = marker.exec(separate)?.[1] || separate || inline || null
  if (
    (inline && unit !== inline) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE|SPC|SPACE|BLDG|LOT)$/.test(unit)) ||
    invalid.test(line.replaceAll('.', '') + ' ' + separate)
  )
    throw Error('Conflicting or invalid situs')
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes = {
    AVENUE: 'Ave',
    STREET: 'St',
    COURT: 'Ct',
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    ROAD: 'Rd',
    LANE: 'Ln',
    TRAIL: 'Trl',
    PARKWAY: 'Pkwy',
    HIGHWAY: 'Hwy',
    TERRACE: 'Ter',
  }
  const suffix =
    suffixes[words.at(-1)] ||
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg St Ter Trl Way Xing'
      .split(' ')
      .find((t) => t.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:BOX|P O|APT|UNIT|SUITE|STE|SPC|SPACE|BLDG|LOT|PARCEL|TRLR|FLOOR|N|S|W|E|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /^\d+ /.test(name) ||
    (!suffix && !/^(?:ROAD|AVENUE|HIGHWAY|HWY|STATE ROUTE) \d+[A-Z]?$/.test(name))
  )
    throw Error('Missing or ambiguous street')
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}
function address(parts, city, zip) {
  if (!/^[A-Z][A-Z '-]+$/.test(city) || invalid.test(city) || !/^9[56]\d{3}(?:-\d{4})?$/.test(zip))
    throw Error('Missing or invalid situs locality')
  return {
    ...parts,
    city_name: city,
    county_name: 'Sutter',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a 12-digit Sutter parcel_id string')
  const r = await tools.http.get(url)
  if (
    !(
      r.status === 200 ||
      (r.status === 206 && r.headers['content-range'] === 'bytes 0-4730089/4730090')
    ) ||
    r.headers.etag !== '"b17166c166a7101da541bb0a3aefb38a"' ||
    r.type !== 'text/csv' ||
    r.body.length !== 4730090
  )
    throw Error('Incomplete county snapshot, HTTP ' + r.status)
  const a = select(r.text(), id)
  site(a)
  // The APN labels the selector only. Save the entire publisher response.
  await tools.capture.save('parcel-' + id.toLowerCase(), r)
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
