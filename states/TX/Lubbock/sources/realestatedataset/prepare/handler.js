// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one Lubbock APN, normalize the situs and omit ambiguous sale amounts.
const url = 'https://realestatedataset.com/data/latest/county=48303.csv'
const header =
  'id,street,unit,city,state,zip,lat,lng,parcel_apn,county_fips,property_type,beds,baths,sqft,lot_sqft,year_built,heating_type,central_air,pool,garage,waterfront,fireplace,basement,last_sold_price,last_sold_date'
const valid = (id) => typeof id === 'string' && /^R[1-9]\d{0,7}$/.test(id)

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
  if (fields.length !== keys.length) throw Error('Unexpected Lubbock CSV columns')
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]))
}

// Check the reported locality and ZIP together. Do not backfill from either.
function supportedPlace(city, zip) {
  if (city === 'LUBBOCK') return /^794(?:0[1347]|1[0-6]|2[34])$/.test(zip)
  const places = {
    ABERNATHY: '79311',
    SHALLOWATER: '79363',
    WOLFFORTH: '79382',
    SLATON: '79364',
    IDALOU: '79329',
    'RANSOM CANYON': '79366',
    'NEW DEAL': '79350',
  }
  return Object.hasOwn(places, city) && places[city] === zip
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  if (!valid(id) || csv.length !== 18568009 || !csv.startsWith(header + '\n') || !csv.endsWith('\n'))
    throw Error('Missing or changed Lubbock 2026-12 release')
  const upper = csv.toUpperCase()
  let a
  for (let pos = upper.indexOf(id); pos !== -1; pos = upper.indexOf(id, pos + id.length)) {
    const line = csv.slice(csv.lastIndexOf('\n', pos) + 1, csv.indexOf('\n', pos))
    const row = parse(line)
    if (clean(row.parcel_apn) !== id) continue
    pos = csv.indexOf('\n', pos) - id.length + 1
    if (a || row.parcel_apn !== id) throw Error('Ambiguous Lubbock APN')
    a = row
  }
  if (
    !a ||
    !/^stp_[a-z0-9]+$/i.test(a.id) ||
    a.county_fips !== '48303' ||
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
    throw Error('Missing or conflicting Lubbock property')
  for (const k of ['lat', 'lng', 'lot_sqft', 'sqft', 'year_built', 'last_sold_price']) {
    if (a[k] === null) continue
    if (!(/^(?:lat|lng)$/.test(k) ? /^-?\d+(?:\.\d+)?$/ : /^[1-9]\d*$/).test(a[k]))
      throw Error('Invalid ' + k)
    a[k] = Number(a[k])
    if (!Number.isFinite(a[k]) || Math.abs(a[k]) > Number.MAX_SAFE_INTEGER) throw Error('Invalid ' + k)
  }
  if (!(a.lat > 33.38 && a.lat < 33.84 && a.lng > -102.1 && a.lng < -101.55))
    throw Error('Inconsistent Lubbock coordinates')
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
  // The December Lubbock release reports no sale prices. No allocation evidence.
  if (a.last_sold_price !== null) throw Error('Unexpected price in Lubbock snapshot')
  return a
}
const clean = (v) => (v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const placeholder =
  /\b(?:NONE|UNK|UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|INVALID|VACANT|UNDEVELOPED|UNDETERMINED|TBD|TBA|TEST|PENDING|NULL|REDACTED|CONFIDENTIAL|MISSING|VARIOUS|MULTIPLE|UNLISTED|UNLOCATED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NO (?:NAME|SITE|ADDRESS|STREET)|NA|N A|X+)\b/
function site(line, city, zip, separate = '') {
  const text = clean(line).replace(/\.(?= |$)/g, '')
  const marker = /(?:^|,? )(?:# ?|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(text)?.[1]
  const other = clean(separate)
  const unit = /^(?:# ?|(?:UNIT|APT|STE|SUITE) #?)?([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(other)?.[1]
  if (
    (other && !unit) ||
    (inline && unit && inline !== unit) ||
    /^(?:0+|APT|UNIT|STE|SUITE)$/.test(unit || inline)
  )
    throw Error('Invalid or conflicting unit')
  const street = text.replace(marker, '')
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:([NS][EW]?|[EW]|NORTH|SOUTH|EAST|WEST) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (ST|AVE|DR|RD|PL|LN|CT|CIR|BLVD|PKWY|TRL|WAY|HWY|LOOP|TER|CV|PASS|RUN|SQ))?(?: ([NS][EW]?|[EW]))?$/.exec(
      street,
    )
  if (
    !m ||
    /^9{5,}/.test(m[1]) ||
    [text, other, city].some((v) => placeholder.test(v.replaceAll('.', ''))) ||
    !/[A-Z]/.test(m[3]) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^79\d{3}(?:-\d{4})?$/.test(zip)
  )
    throw Error('Missing or invalid property address')
  const [, number, pre, name, type, post] = m
  const route = /^(?:CR|COUNTY ROAD|FM|US HWY|HWY|STATE HIGHWAY|SL|LOOP) ([1-9]\d*[A-Z]?)$/.exec(name)
  const avenue = /^(?:AVENUE|AVE) [A-Z]{1,2}$/.test(name)
  if (
    (!type && !route && !avenue) ||
    (!avenue &&
      /\b(?:UNIT|STE|SUITE|LOT|BLDG|APT|BOX|[NS][EW]?|[EW]|NORTH|SOUTH|EAST|WEST|ST|AVE|RD|DR|PL)\b/.test(
        name,
      ))
  )
    throw Error('Ambiguous street')
  return {
    street_number: number,
    street_pre_directional_text: pre?.length > 2 ? pre[0] : pre || null,
    street_name: name,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: post || null,
    unit_identifier: unit || inline || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    route_number: route?.[1] || null,
    state_code: 'TX',
    country_code: 'US',
    county_name: 'Lubbock',
  }
}

function siteOf(a) {
  const addr = site(a.street, clean(a.city), a.zip, a.unit)
  if (a.property_type === 'condo' && !addr.unit_identifier) throw Error('Missing condominium unit')
  return addr
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a Lubbock parcel_id string is accepted')
  const r = await tools.http.get(url)
  if (
    !(
      r.status === 200 ||
      (r.status === 206 && r.headers['content-range'] === 'bytes 0-18568008/18568009')
    ) ||
    r.headers.etag !== '"7408323d33fd040d249fafeac40f2391"' ||
    r.type !== 'text/csv' ||
    r.body.length !== 18568009
  )
    throw Error('Incomplete county snapshot, HTTP ' + r.status)
  const a = select(r.text(), id)
  siteOf(a)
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
