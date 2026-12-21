const url =
  'https://utility.arcgis.com/usrsvcs/servers/d595ae995fb049d3ac54919ebf24b1ac/rest/services/HartfordOpenDataTables/FeatureServer/0/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const bad =
  /\b(?:N\/A|NONE|NULL|UNASSIGNED|UNK|UNKNOWN|NA|VACANT|UNNAMED|VARIOUS|MULTIPLE|NOT AVAILABLE|NO ADDRESS|NO STREET|TBD|UNAVAILABLE|PENDING|UNDETERMINED|NOT ASSIGNED|NOT APPLICABLE|UNDEFINED|NO NAME|PO BOX|TEST)\b/
function address(line, place, postal, unit) {
  let street = clean(line),
    city = clean(place),
    zip = clean(postal),
    u = clean(unit)
  if (
    bad.test(street + ' ' + city + ' ' + u) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^06\d{3}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Invalid property address')
  const extra = street.match(
    / (?:APT\.? *#? *|UNIT *#? *|SUITE *#? *|STE *#? *|# *)([A-Z0-9-]+)$/,
  )
  if (extra) {
    if (u && u !== extra[1]) throw Error('Unit conflict')
    u = extra[1]
    street = street.slice(0, -extra[0].length)
  }
  if (
    u &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(u) ||
      /^0+$|^(?:APT|UNIT|SUITE|REAR|STE)$/.test(u))
  )
    throw Error('Invalid unit')
  const tokens = street.replace(/\./g, '').split(' '),
    number = tokens.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AV: 'Ave',
    AVE: 'Ave',
    AVENUE: 'Ave',
    DR: 'Dr',
    DRIVE: 'Dr',
    LN: 'Ln',
    LANE: 'Ln',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CT: 'Ct',
    COURT: 'Ct',
    PL: 'Pl',
    PLACE: 'Pl',
    TER: 'Ter',
    TERRACE: 'Ter',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    WAY: 'Way',
    PKWY: 'Pkwy',
    PARKWAY: 'Pkwy',
    HWY: 'Hwy',
    HIGHWAY: 'Hwy',
    TPKE: 'Tpke',
    TURNPIKE: 'Tpke',
    TRL: 'Trl',
    TRAIL: 'Trl',
    SQ: 'Sq',
    SQUARE: 'Sq',
    EXT: 'Ext',
    PATH: 'Path',
    PIKE: 'Pike',
  }[tokens.pop()]
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|FLOOR|BLDG|REAR|LOT|ST|RD|AVE|DR|LN|CT)\b/.test(
      name,
    )
  )
    throw Error('Missing or ambiguous site')
  return {
    country_code: 'US',
    county_name: 'Capitol Planning Region',
    state_code: 'CT',
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
  }
}

// City of Hartford Accela export. DateIssued is UTC.
function day(d) {
  if (
    typeof d !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(d) ||
    d < '2020-01-01' ||
    !Number.isFinite(Date.parse(d)) ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw Error('Expected calendar day from 2020 onward')
  return d
}
function identifier(id) {
  if (typeof id !== 'string' || !/^[A-Z]+(?:-[A-Z]+)*-\d{2}-\d{6}$/.test(id))
    throw Error('Invalid Hartford permit number')
  return id
}
function rows(j) {
  if (j.error || j.exceededTransferLimit || !Array.isArray(j.features))
    throw Error('Invalid or truncated permit result')
  return j.features.map((x) => x.attributes)
}
function listed(r) {
  if (!Number.isSafeInteger(r.DateIssued) || r.DateIssued % 86400000)
    throw Error('Invalid issue date')
  return {
    request_identifier: identifier(r.RECORD_ID),
    issued: day(new Date(r.DateIssued).toISOString().slice(0, 10)),
  }
}
function query(id, date) {
  return {
    where: [
      "RECORD_ID='" +
        identifier(id) +
        "' AND DateIssued=DATE '" +
        day(date) +
        "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function permit(j, id, date) {
  const all = rows(j),
    r = all[0]
  if (
    all.length !== 1 ||
    r.RECORD_ID !== id ||
    listed(r).issued !== date ||
    !Number.isSafeInteger(r.OBJECTID) ||
    r.OBJECTID <= 0 ||
    !/^\d{9}$/.test(r.PARCEL_ID) ||
    /^0+$/.test(r.PARCEL_ID)
  )
    throw Error('Missing, duplicate or conflicting permit')
  const unit = clean(r.UNIT),
    location = clean(r.Location),
    city = clean(r.PROPERTY_CITY),
    zip = clean(r.PROPERTY_ZIP)
  if (unit && !location.endsWith(' ' + unit))
    throw Error('Conflicting permit unit')
  const street = unit ? location.slice(0, -unit.length - 1) : location
  if (
    city !== 'HARTFORD' ||
    clean(r.PROPERTY_STATE) !== 'CT' ||
    !zip ||
    clean(r.PROPERTY_ADDRESS) !==
      street + (unit ? ', #' + unit : '') + ', ' + city + ', CT ' + zip
  )
    throw Error('Conflicting permit site')
  const site = address(street, city, zip, unit)
  const kind = clean(r.B1_APP_TYPE_ALIAS)
  const type = {
    'ELECTRICAL PERMIT': 'Electrical',
    'MECHANICAL PERMIT': 'MechanicalHVAC',
    'PLUMBING PERMIT': 'Plumbing',
    'RESIDENTIAL ALTERATION PERMIT': 'GeneralBuilding',
    'COMMERCIAL ALTERATION PERMIT': 'GeneralBuilding',
    'RESIDENTIAL SOLAR/PV PERMIT': 'Solar',
    'COMMERCIAL SOLAR/PV PERMIT': 'Solar',
    'RESIDENTIAL ADDITION PERMIT': 'BuildingAddition',
    'COMMERCIAL ADDITION PERMIT': 'BuildingAddition',
    'DEMOLITION PERMIT': 'Demolition',
  }[kind]
  const status = {
    ISSUED: 'Permitted',
    CLOSED: 'Permitted',
    'CLOSED - COMPLETE': 'Completed',
    'FINAL INSPECTION COMPLETE': 'Completed',
    CANCELLED: 'Cancelled',
    VOID: 'Cancelled',
    'ON HOLD': 'OnHold',
  }[clean(r.RECORD_STATUS)]
  if (!type || !status) throw Error('Unsupported permit type or status')
  const p = {
    permit_number: r.RECORD_ID,
    permit_issue_date: date,
    improvement_type: type,
    improvement_status: status,
    contractor_type: null,
    completion_date: null,
  }
  if (clean(r.DATE_OPENED))
    p.application_received_date = day(clean(r.DATE_OPENED))
  if (clean(r.DATE_CLOSED)) p.permit_close_date = day(clean(r.DATE_CLOSED))
  if (p.application_received_date > date || p.permit_close_date < date)
    throw Error('Conflicting permit dates')
  const work = clean(r.DESCRIPTION)
  if (type === 'GeneralBuilding' && /^ROOFING\b/.test(work))
    p.improvement_type = 'Roofing'
  if (/^(?:ROOFING )?REPLACEMENT\b/.test(work))
    p.improvement_action = 'Replacement'
  else if (kind.includes('ALTERATION') || /^REMODEL\b/.test(work))
    p.improvement_action = 'Alteration'
  else if (type === 'BuildingAddition') p.improvement_action = 'Addition'
  else if (type === 'Demolition') p.improvement_action = 'Remove'
  else if (/^REMOVAL AND REINSTALLATION\b/.test(work))
    p.improvement_action = 'Other'
  return { p, site, r }
}

async function get(tools, q) {
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: q,
  })
  if (reply.status !== 200) throw Error('HTTP ' + reply.status)
  return reply
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || day(from) > day(to))
    throw Error('Only ordered dates are accepted')
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const reply = await get(tools, {
    where: [
      "DateIssued >= DATE '" + from + "' AND DateIssued < DATE '" + end + "'",
    ],
    outFields: ['RECORD_ID,DateIssued'],
    orderByFields: ['DateIssued,RECORD_ID'],
    returnGeometry: ['false'],
    f: ['json'],
  })
  const result = rows(reply.json()).map(listed)
  if (
    result.some((r) => r.issued < from || r.issued > to) ||
    new Set(result.map((r) => r.request_identifier)).size !== result.length
  )
    throw Error('Duplicate or out-of-range permit')
  return { rows: result, listed_count: result.length }
}
export async function fetch({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'issued,request_identifier'
  )
    throw Error('Expected unchanged date list row')
  const { request_identifier: id, issued } = input
  const reply = await get(tools, query(id, issued))
  permit(reply.json(), id, issued)
  await tools.capture.save('source', reply)
}
