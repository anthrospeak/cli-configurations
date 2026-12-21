// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one Snohomish APN, normalize the situs and omit ambiguous sale amounts.
const url = 'https://realestatedataset.com/data/latest/county=53061.csv'
const header =
  'id,street,unit,city,state,zip,lat,lng,parcel_apn,county_fips,property_type,beds,baths,sqft,lot_sqft,year_built,heating_type,central_air,pool,garage,waterfront,fireplace,basement,last_sold_price,last_sold_date'
const valid = (id) => typeof id === 'string' && /^(?!0{14}$)\d{14}$/.test(id)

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
  if (fields.length !== keys.length)
    throw Error('Unexpected Snohomish CSV columns')
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]))
}

// Require both components from the record. Reject misplaced rows even when
// the publisher supplies a Snohomish FIPS code.
function supportedPlace(city, zip) {
  const codes = {
    MARYSVILLE: /^9827[01]$/,
    'LAKE STEVENS': /^982(58|05)$/,
    BOTHELL: /^980(12|21|11)$/,
    EVERETT: /^9820[134568]$/,
    ARLINGTON: /^98223$/,
    SNOHOMISH: /^982(90|96)$/,
    EDMONDS: /^9802[06]$/,
    LYNNWOOD: /^980(87|36|37)$/,
    MONROE: /^98272$/,
    STANWOOD: /^98292$/,
    MUKILTEO: /^98275$/,
    'MOUNTLAKE TERRACE': /^98043$/,
    'MILL CREEK': /^98012$/,
    'GRANITE FALLS': /^98252$/,
    SULTAN: /^98294$/,
    'GOLD BAR': /^98251$/,
    BRIER: /^98036$/,
    DARRINGTON: /^98241$/,
    WOODINVILLE: /^9807[27]$/,
    TULALIP: /^98271$/,
    WOODWAY: /^98020$/,
    INDEX: /^98256$/,
    'HAT ISLAND': /^98206$/,
  }
  return Object.hasOwn(codes, city) && codes[city].test(zip)
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  if (
    !valid(id) ||
    csv.length !== 52119921 ||
    !csv.startsWith(header + '\n') ||
    !csv.endsWith('\n')
  )
    throw Error('Missing or changed Snohomish 2026-12 release')
  let a
  for (
    let pos = csv.indexOf(id);
    pos !== -1;
    pos = csv.indexOf(id, pos + id.length)
  ) {
    const line = csv.slice(
      csv.lastIndexOf('\n', pos) + 1,
      csv.indexOf('\n', pos),
    )
    const row = parse(line)
    if (row.parcel_apn?.trim() !== id) continue
    if (a || row.parcel_apn !== id) throw Error('Ambiguous Snohomish APN')
    a = row
  }
  if (
    !a ||
    !/^stp_[a-z0-9]+$/i.test(a.id) ||
    a.county_fips !== '53061' ||
    a.state !== 'WA' ||
    !supportedPlace(clean(a.city), a.zip)
  )
    throw Error('Missing or conflicting Snohomish property')
  for (const k of [
    'lat',
    'lng',
    'lot_sqft',
    'sqft',
    'year_built',
    'last_sold_price',
  ]) {
    if (a[k] === null) continue
    if (
      !(/^(?:lat|lng)$/.test(k) ? /^-?\d+(?:\.\d+)?$/ : /^[1-9]\d*$/).test(a[k])
    )
      throw Error('Invalid ' + k)
    a[k] = Number(a[k])
    if (!Number.isFinite(a[k]) || Math.abs(a[k]) > Number.MAX_SAFE_INTEGER)
      throw Error('Invalid ' + k)
  }
  if (!(a.lat > 47.7 && a.lat < 48.36 && a.lng > -122.5 && a.lng < -120.85))
    throw Error('Inconsistent Snohomish coordinates')
  const d = a.last_sold_date
  if (d === null && a.last_sold_price === null) return a
  if (
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    d < '1800-01-01' ||
    d === '1899-12-30' ||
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
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|PLACE|LN|LANE|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw Error('Missing, conflicting or unsupported Snohomish situs')
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      PLACE: 'Pl',
      LANE: 'Ln',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Snohomish',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}

function siteOf(a) {
  return address(a.street, a.unit, a.city, a.zip)
}
async function acquireParcel({ input, params, tools }) {
  const id =
    typeof input?.parcel_id === 'string'
      ? input.parcel_id.replace(/^061-/, '')
      : null
  if (
    !valid(id) ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a 14-digit Snohomish parcel_id string is accepted')
  const r = await tools.http.get(url)
  if (
    !(
      r.status === 200 ||
      (r.status === 206 &&
        r.headers['content-range'] === 'bytes 0-52119920/52119921')
    ) ||
    r.headers.etag !== '"230b4b0f14623ff0bb8234465f2bea36"' ||
    r.type !== 'text/csv' ||
    r.body.length !== 52119921
  )
    throw Error('Incomplete county snapshot, HTTP ' + r.status)
  const a = select(r.text(), id)
  siteOf(a)
  // The APN labels the selector only. Save the entire publisher response.
  await tools.capture.save('parcel-' + id, r)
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
