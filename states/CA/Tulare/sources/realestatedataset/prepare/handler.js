// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one Tulare APN, normalize the situs and omit ambiguous sale amounts.
const url = 'https://realestatedataset.com/data/latest/county=06107.csv'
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
  if (fields.length !== keys.length) throw Error('Unexpected Tulare CSV columns')
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]))
}

// Check the reported locality and ZIP together. Do not backfill from either.

function supportedPlace(city, zip) {
  const zips = {
    VISALIA: ['93291', '93292', '93277'],
    TULARE: ['93274'],
    PORTERVILLE: ['93257', '93258'],
    DINUBA: ['93618'],
    EXETER: ['93221'],
    LINDSAY: ['93247'],
    WOODLAKE: ['93286'],
    SPRINGVILLE: ['93265'],
    FARMERSVILLE: ['93223'],
    OROSI: ['93647'],
    EARLIMART: ['93219'],
    STRATHMORE: ['93267'],
    'TERRA BELLA': ['93270'],
    'THREE RIVERS': ['93271'],
    PIXLEY: ['93256'],
    IVANHOE: ['93235'],
    CUTLER: ['93615'],
    TIPTON: ['93272'],
    KINGSBURG: ['93631'],
    GOSHEN: ['93227', '93291'],
    POPLAR: ['93257'],
    RICHGROVE: ['93261'],
    ALPAUGH: ['93201'],
    POSEY: ['93260'],
    'CALIFORNIA HOT SPRINGS': ['93207'],
    DUCOR: ['93218'],
    TRAVER: ['93673'],
    'LEMON COVE': ['93244'],
    REEDLEY: ['93654'],
    WOODVILLE: ['93257', '93274'],
    BADGER: ['93603'],
    SULTANA: ['93666'],
    'ORANGE COVE': ['93646'],
    DELANO: ['93215'],
    'CAMP NELSON': ['93208', '93265'],
    YETTEM: ['93670'],
    WAUKENA: ['93282'],
    CORCORAN: ['93212'],
    PONDEROSA: ['93265'],
    ALLENSWORTH: ['93219'],
  }
  return Object.hasOwn(zips, clean(city)) && zips[clean(city)].includes(zip)
}
function site(a) {
  if (
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    a.lat < 35.78 ||
    a.lat > 36.76 ||
    a.lng < -119.60 ||
    a.lng > -117.95
  )
    throw Error('Inconsistent coordinates')
  const parts = street(a.street, a.unit)
  if (a.property_type === 'condo' && !parts.unit_identifier) throw Error('Missing condo unit')
  return address(parts, clean(a.city), a.zip)
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  if (!valid(id) || csv.length !== 21703191 || !csv.startsWith(header + '\n') || !csv.endsWith('\n'))
    throw Error('Missing or changed Tulare 2026-12 release')
  let a
  for (let pos = csv.indexOf(id); pos !== -1; pos = csv.indexOf(id, pos + id.length)) {
    const line = csv.slice(csv.lastIndexOf('\n', pos) + 1, csv.indexOf('\n', pos))
    const row = parse(line)
    if (row.parcel_apn?.trim() !== id) continue
    if (a || row.parcel_apn !== id) throw Error('Ambiguous Tulare APN')
    a = row
  }
  if (
    !a ||
    !/^stp_[a-z0-9]+$/i.test(a.id) ||
    a.county_fips !== '06107' ||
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
    throw Error('Missing or conflicting Tulare property')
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
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/
function street(text, separateUnit) {
  if (typeof text !== 'string' || (separateUnit != null && typeof separateUnit !== 'string'))
    throw Error('Invalid street or unit')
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
  if (!/^[A-Z][A-Z '-]+$/.test(city) || invalid.test(city) || !/^93\d{3}(?:-\d{4})?$/.test(zip))
    throw Error('Missing or invalid situs locality')
  return {
    ...parts,
    city_name: city,
    county_name: 'Tulare',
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
    throw Error('Expected only a 12-digit Tulare parcel_id string')
  const r = await tools.http.get(url)
  if (
    !(
      r.status === 200 ||
      (r.status === 206 && r.headers['content-range'] === 'bytes 0-21703192/21703193')
    ) ||
    r.headers.etag !== '"0ca8a484d7666ce140a2184e08ad1d96"' ||
    r.type !== 'text/csv' ||
    r.body.length !== 21703193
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
