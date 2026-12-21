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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return d
}
function identifier(id) {
  if (typeof id !== 'string' || !/^[A-Z]+(?:-[A-Z]+)*-\d{2}-\d{6}$/.test(id))
    throw invalidSourceRecord;
  return id
}
function rows(j) {
  if (j.error || j.exceededTransferLimit || !Array.isArray(j.features))
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const unit = clean(r.UNIT),
    location = clean(r.Location),
    city = clean(r.PROPERTY_CITY),
    zip = clean(r.PROPERTY_ZIP)
  if (unit && !location.endsWith(' ' + unit))
    throw invalidSourceRecord;
  const street = unit ? location.slice(0, -unit.length - 1) : location
  if (
    city !== 'HARTFORD' ||
    clean(r.PROPERTY_STATE) !== 'CT' ||
    !zip ||
    clean(r.PROPERTY_ADDRESS) !==
      street + (unit ? ', #' + unit : '') + ', ' + city + ', CT ' + zip
  )
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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

async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, obj, key = type) {
    await writeJson(key, obj)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_source',
    )
  }
  async function evidence(name, req) {
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }

  const req = caps[0]?.request,
    q = req?.multiValueQueryString
  const id = identifier(input.captures.request_identifier),
    date = q?.where?.[0]?.match(/DATE '(\d{4}-\d\d-\d\d)'$/)?.[1]
  const expected = query(id, date)
  if (
    caps.length !== 1 ||
    caps[0].name !== 'source' ||
    req.url !== url ||
    req.method !== 'GET' ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw Error('Conflicting permit request')
  const { p, r, site } = permit(
    JSON.parse(await readCapture('source')),
    id,
    date,
  )
  await evidence('source', req)
  await emit('property_improvement', p)
  await emit('normalized_address', site)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await emit('parcel', { parcel_identifier: r.PARCEL_ID })
  await link(
    'parcel_has_property_improvement',
    'parcel',
    'property_improvement',
  )
  const prop = {
    parcel_identifier: r.PARCEL_ID,
    property_type: site.unit_identifier ? 'Unit' : 'Building',
    property_legal_description_text: null,
  }
  if (/^Residential /.test(r.B1_APP_TYPE_ALIAS))
    prop.property_usage_type = 'Residential'
  if (/^Commercial /.test(r.B1_APP_TYPE_ALIAS))
    prop.property_usage_type = 'Commercial'
  await emit('property', prop)
  await link(
    'property_has_property_improvement',
    'property',
    'property_improvement',
  )
  const params = Object.entries(expected)
    .map(
      ([k, [v]]) =>
        k +
        '=' +
        encodeURIComponent(v).replace(/'/g, '%27').replace(/[*]/g, '%2A'),
    )
    .join('&')
  await emit('file', {
    name: 'Hartford permit ' + id + '.json',
    original_url: url + '?' + params,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
