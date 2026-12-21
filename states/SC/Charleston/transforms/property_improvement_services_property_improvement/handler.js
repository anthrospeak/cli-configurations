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

function verify(c, url, args) {
  const r = c.request,
    q = r.multiValueQueryString
  check(
    r.method === 'GET' &&
      r.url === url &&
      r.body == null &&
      Object.keys(q).length === Object.keys(args).length &&
      Object.keys(args).every(
        (k) => JSON.stringify(q[k]) === JSON.stringify(args[k]),
      ),
    'Unexpected source request',
  )
}
function writer(ctx) {
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await ctx.writeJson(
      key,
      ctx.input.captures.captures.find((c) => c.name === name).request,
    )
    await link(
      'source_http_request_has_source_document',
      key,
      ctx.input.capture_documents[name],
    )
  }
  async function emit(type, value, name, key = type) {
    await ctx.writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + name,
    )
    return key
  }
  return { link, source, emit }
}

async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures,
    c = caps[0]
  check(caps.length === 1 && c.name === 'permit', 'Expected one permit capture')
  const id = Number(
    /^ObjectID=(\d+) AND /.exec(c.request.multiValueQueryString.where[0])?.[1],
  )
  const { a, key, address } = permit(
    JSON.parse(await ctx.readCapture('permit')),
    id,
  )
  verify(c, url, request(byPermit(key)))
  const { source, emit, link } = writer(ctx)
  await source('permit')
  const desc = norm(a.USER_Description)
  const improvement_action = /\b(?:ADDITION|ADDITIONS)\b/.test(desc)
    ? 'Addition'
    : /\b(?:REMODEL|RENOVATION)\b/.test(desc)
      ? 'Alteration'
      : /\b(?:NEW (?:SINGLE|RESIDENTIAL|MULTI)|CONSTRUCT SINGLE FAMILY RESIDENCE)\b/.test(
            desc,
          )
        ? 'New'
        : null
  const p = await emit(
    'property_improvement',
    {
      permit_number: key.permit_number,
      permit_issue_date: key.issue_date,
      improvement_status: 'Permitted',
      improvement_type: 'ResidentialConstruction',
      improvement_action,
      contractor_type: null,
      application_received_date: null,
      completion_date: null,
    },
    'permit',
  )
  await link(
    'property_improvement_has_address',
    p,
    await emit('normalized_address', address, 'permit'),
  )
  await link(
    'parcel_has_property_improvement',
    await emit('parcel', { parcel_identifier: a.USER_TMS }, 'permit'),
    p,
  )
  await link(
    'property_has_property_improvement',
    await emit(
      'property',
      {
        parcel_identifier: a.USER_TMS,
        property_type: 'LandParcel',
        property_legal_description_text: null,
      },
      'permit',
    ),
    p,
  )
  await link(
    'property_improvement_has_file',
    p,
    await emit(
      'file',
      {
        name:
          'County of Charleston, South Carolina. Building Permits 2025, ' +
          key.permit_number,
        original_url:
          url +
          '?where=ObjectID%3D' +
          id +
          '&outFields=%2A&returnGeometry=false&orderByFields=ObjectID&f=json',
      },
      'permit',
    ),
  )
}




export async function handler(context) {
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
