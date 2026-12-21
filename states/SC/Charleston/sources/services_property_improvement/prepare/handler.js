const valid = (id) =>
  typeof id === 'string' && /^(?!0{10})\d{10}[AB]?$/.test(id)
function check(ok, message) {
  if (!ok) throw Error(message)
}
const norm = (x) =>
  (x ?? '').trim().toUpperCase().replaceAll('.', '').replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  CRST: 'Crst',
  CREST: 'Crst',
  CV: 'Cv',
  COVE: 'Cv',
  DR: 'Dr',
  DRIVE: 'Dr',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  LN: 'Ln',
  LANE: 'Ln',
  LOOP: 'Loop',
  PASS: 'Pass',
  PATH: 'Path',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  PL: 'Pl',
  PLACE: 'Pl',
  PT: 'Pt',
  POINT: 'Pt',
  RD: 'Rd',
  ROAD: 'Rd',
  RUN: 'Run',
  ST: 'St',
  STREET: 'St',
  TER: 'Ter',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  TRL: 'Trl',
  WAY: 'Way',
  WALK: 'Walk',
  LANDING: 'Lndg',
  LNDG: 'Lndg',
  TRCE: 'Trce',
  TRACE: 'Trce',
  SQ: 'Sq',
  SQUARE: 'Sq',
  CROSSING: 'Xing',
  XING: 'Xing',
}
const invalid =
  /\b(?:VACANT|NO SITE|NAME UNKNOWN|PARCEL|NO NAME|NOT AVAILABLE|NOT ASSIGNED|NOT SET|NO ADDRESS|UNKNOWN|UNNAMED|UNASSIGNED|NONE|NULL|TBD|TBA|PENDING|NOT APPLICABLE|NA|N A|UNK|UNDEFINED|MULTIPLE|VARIOUS|MISSING|REDACTED|TEST|UNAVAILABLE|UNADDRESSED|X+)\b/
const direction = (s) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s)
function site(raw, city = null, zip = null) {
  const line = norm(raw)
  const unit = line.match(
    /,? (?:UNIT |APT |STE |SUITE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/,
  )
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    post = direction(words.at(-1)) ? words.pop() : null
  const type = suffix[words.pop()],
    pre = words.length > 1 && direction(words[0]) ? words.shift() : null
  const name = words.join(' ')
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^9{5,}/.test(number) &&
      type &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      !invalid.test(line) &&
      !/(?:\b(?:LOT|TRACT|BOX|UNIT|APT|SUITE|STE|BLDG|BUILDING|TRLR|ADDRESS)\b| \d+ )/.test(
        name,
      ) &&
      !/^0+$/.test(unit?.[1]) &&
      !words.some((v, i) => suffix[v] && /^\d/.test(words[i + 1])),
    'Unnumbered, incomplete or ambiguous property street',
  )
  if (city !== null || zip !== null)
    check(
      /^[A-Z][A-Z '-]+$/.test(city) &&
        !invalid.test(city) &&
        /^294\d\d$/.test(zip),
      'Invalid site locality',
    )
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Charleston',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

// Charleston County GIS item 57fc23d874ed449a98497296e77532d4.
// This is the issued residential permit layer, not an assessor construction file.
const url =
  'https://services.arcgis.com/jR9eNCjAkxwH2nLe/arcgis/rest/services/Building_Permits_2025/FeatureServer/47/query'
function day(s) {
  check(
    typeof s === 'string' &&
      /^2025-\d\d-\d\d$/.test(s) &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    'Expected a date in the 2025 permit release',
  )
  return s
}
const request = (where) => ({
  where: [where],
  outFields: ['*'],
  returnGeometry: ['false'],
  orderByFields: ['ObjectID'],
  f: ['json'],
})
function rows(d) {
  check(
    !d.error && !d.exceededTransferLimit && Array.isArray(d.features),
    'Incomplete Charleston permits',
  )
  return d.features.map((x) => x.attributes)
}
function identity(a) {
  check(
    Number.isSafeInteger(a.ObjectID) &&
      a.ObjectID > 0 &&
      typeof a.USER_Permit === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9.\/-]{1,60}$/.test(a.USER_Permit) &&
      !invalid.test(norm(a.USER_Permit)),
    'Invalid permit identifier',
  )
  return {
    object_id: a.ObjectID,
    permit_number: a.USER_Permit,
    issue_date: day(a.USER_Date),
  }
}
function byPermit(key) {
  return (
    'ObjectID=' +
    key.object_id +
    " AND USER_Date = DATE '" +
    key.issue_date +
    "' AND USER_Permit='" +
    key.permit_number +
    "'"
  )
}
function permit(data, id) {
  const list = rows(data)
  check(
    list.length === 1 && list[0].ObjectID === id,
    'Missing or ambiguous permit',
  )
  const a = list[0],
    key = identity(a)
  check(
    valid(a.USER_TMS) &&
      norm(a.USER_Address) === norm(a.IN_Address) &&
      !norm(a.IN_Address2) &&
      !norm(a.IN_Address3),
    'Conflicting site input or missing TMS',
  )
  // Use a geocoded locality only for an exact point whose street agrees with the permit.
  // A street interpolation does not establish a postal address.
  const [street, place, ...extra] = norm(a.USER_Address).split(/, */)
  const addr = site(street)
  const city = norm(a.City),
    zip = norm(a.Postal)
  const inputCity = norm(a.IN_City)
    .replace(/^(?:TOWN|CITY) OF /, '')
    .replace(/^MT /, 'MOUNT ')
  check(!inputCity || inputCity === city, 'Conflicting input city')
  const point = a.Addr_type === 'PointAddress'
  check(
    a.Status === 'M' &&
      (point || a.Addr_type === 'StreetAddress') &&
      norm(a.Region) === 'SC' &&
      (!norm(a.Subregion) || norm(a.Subregion) === 'CHARLESTON') &&
      (!place || place === city || place === city + ' SC') &&
      !extra.length &&
      !norm(a.SubAddr) &&
      !norm(a.UnitType) &&
      !norm(a.UnitName) &&
      !addr.unit_identifier,
    'Unresolved permit address or unit',
  )
  check(
    addr.street_number === norm(a.AddNum) &&
      addr.street_name === norm(a.StName) &&
      addr.street_suffix_type === suffix[norm(a.StType)] &&
      addr.street_pre_directional_text === (norm(a.StPreDir) || null) &&
      addr.street_post_directional_text === (norm(a.StDir) || null) &&
      JSON.stringify(site(a.StAddr)) === JSON.stringify(addr) &&
      norm(a.Match_addr) === [norm(a.StAddr), city, 'SC', zip].join(', ') &&
      norm(a.Place_addr) === norm(a.Match_addr) &&
      (!norm(a.IN_Postal) || norm(a.IN_Postal) === zip) &&
      (!norm(a.IN_Region) || norm(a.IN_Region) === 'SC'),
    'Geocoder conflicts with permit',
  )
  return { a, key, address: point ? site(street, city, zip) : addr }
}

async function get(tools, where) {
  const r = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: request(where),
  })
  check(r.status === 200, 'Permit HTTP ' + r.status)
  return r
}
export async function list({ from, to, params, tools }) {
  check(
    !Object.keys(params ?? {}).length && day(from) <= day(to),
    'Expected dates only',
  )
  const r = await get(
    tools,
    "USER_Date >= DATE '" + from + "' AND USER_Date <= DATE '" + to + "'",
  )
  const seen = new Set()
  return rows(r.json()).map((a) => {
    const key = identity(a)
    check(
      !seen.has(key.object_id) &&
        key.issue_date >= from &&
        key.issue_date <= to,
      'Repeated permit or wrong date',
    )
    seen.add(key.object_id)
    return key
  })
}
export async function fetch({ input, params, tools }) {
  check(
    input &&
      !Array.isArray(input) &&
      Object.keys(input).sort().join() ===
        'issue_date,object_id,permit_number' &&
      !Object.keys(params ?? {}).length,
    'Expected an original permit list record',
  )
  const key = identity({
    ObjectID: input.object_id,
    USER_Date: input.issue_date,
    USER_Permit: input.permit_number,
  })
  const r = await get(tools, byPermit(key))
  const row = permit(r.json(), key.object_id)
  check(JSON.stringify(row.key) === JSON.stringify(key), 'Changed permit row')
  await tools.capture.save('permit', r)
}
