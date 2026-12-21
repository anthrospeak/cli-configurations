const endpoint = 'https://data.ca.gov/api/3/action/datastore_search'
const resource = 'fe505d9b-8c36-42ba-ba30-08bc4f34e022'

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
    throw invalidSourceRecord;
  const unit = marker.exec(separate)?.[1] || separate || inline || null
  if (
    (inline && unit !== inline) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE|SPC|SPACE|BLDG|LOT)$/.test(unit)) ||
    invalid.test(line.replaceAll('.', '') + ' ' + separate)
  )
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
function day(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function query(date, key) {
  const filters = { CNTY_NAME: 'Tulare', JURIS_NAME: 'TULARE COUNTY', BP_ISSUE_DT1: date }
  if (key) {
    filters._id = Number(key.request_identifier)
    filters.JURS_TRACKING_ID = key.tracking_id
  }
  return {
    resource_id: [resource],
    filters: [JSON.stringify(filters)],
    limit: [key ? '2' : '1000'],
  }
}
function read(data, date) {
  const d = data.result
  if (
    data.success !== true ||
    d?.resource_id !== resource ||
    !Array.isArray(d.records) ||
    d.total !== d.records.length ||
    d.records.some(
      (r) =>
        r.CNTY_NAME !== 'Tulare' ||
        r.JURIS_NAME !== 'TULARE COUNTY' ||
        r.BP_ISSUE_DT1 !== date ||
        !Number.isSafeInteger(r._id) ||
        r._id <= 0,
    )
  )
    throw invalidSourceRecord;
  return d.records
}
// Only a single issued Tulare building permit qualifies. Ignore planning IDs,
// multi-permit totals and other jurisdictions' tracking-number conventions.
function identify(r) {
  if (
    r.NO_BUILDING_PERMITS !== 1 ||
    typeof r.JURS_TRACKING_ID !== 'string' ||
    !/^[AF]\d{7}$/.test(r.JURS_TRACKING_ID) ||
    r.UNIT_CAT !== 'SFD'
  )
    return null
  if (
    !day(r.BP_ISSUE_DT1) ||
    !Number.isInteger(r.YEAR) ||
    Number(r.BP_ISSUE_DT1.slice(0, 4)) !== r.YEAR
  )
    return null
  if (![0, 1].includes(r.NO_OTHER_FORMS_OF_READINESS) ||
      (r.CO_ISSUE_DT1 == null) !== (r.NO_OTHER_FORMS_OF_READINESS === 0)) return null
  if (r.CO_ISSUE_DT1 != null && (!day(r.CO_ISSUE_DT1) || r.CO_ISSUE_DT1 < r.BP_ISSUE_DT1))
    throw Error('Inconsistent occupancy date')
  return {
    request_identifier: String(r._id),
    tracking_id: r.JURS_TRACKING_ID,
    issued: r.BP_ISSUE_DT1,
  }
}

function site(r) {
  if (typeof r.APN !== 'string' || !/^(?!000-000-000|999-999-999)\d{3}-\d{3}-\d{3}$/.test(r.APN))
    throw invalidSourceRecord;
  // Compare the reported location with the full HCD-standardized situs,
  // including direction and unit. A geocoder may drop those components.
  const std = /^([^,]+)(?:, #([A-Z0-9-]+))?, ([A-Z][A-Z '-]*), CALIFORNIA, (93\d{3})$/.exec(
    clean(r.STD_ADDRESS),
  )
  if (!std || !supportedPlace(std[3], std[4])) throw Error('Invalid HCD site')
  const [ , line, unit, city, zip ] = std
  const reported = clean(r.STREET_ADDRESS).replace(/\s+,/g, ',')
  const ending = [' ' + city + ', CA ' + zip, ' ' + city + ', CA', ' ' + city]
    .find((x) => reported.endsWith(x))
  if (!ending) throw Error('Conflicting reported locality')
  const raw = street(reported.slice(0, -ending.length).replace(/ UNIT: (?:UNIT ?)?#?/, ' UNIT '))
  if (JSON.stringify(raw) !== JSON.stringify(street(line, unit)))
    throw invalidSourceRecord;
  for (const value of [r.PROJECT_NAME, r.NOTES]) {
    for (const m of clean(value).matchAll(
      /\b(?:UNIT|APT|SUITE|STE|SPACE|SPC)\s*[:#]?\s*([A-Z]|\d+[A-Z]?)\b/g,
    ))
      if (m[1] !== raw.unit_identifier) throw Error('Conflicting project unit')
  }
  return address(raw, city, zip)
}
function single(data, key) {
  const rows = read(data, key.issued)
  if (rows.length !== 1) throw invalidSourceRecord;
  const r = rows[0],
    actual = identify(r)
  if (!actual || Object.keys(actual).some((k) => actual[k] !== key[k]))
    throw Error('Building permit identity mismatch')
  return { r, address: site(r) }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const list = input.captures.captures
  const req = list[0]?.request,
    q = req?.multiValueQueryString
  if (
    list.length !== 1 ||
    list[0].name !== 'permit' ||
    req.url !== endpoint ||
    req.method !== 'GET' ||
    req.body != null ||
    Object.keys(q).sort().join() !== 'filters,limit,resource_id'
  )
    throw invalidSourceRecord;
  const filters = JSON.parse(q.filters[0])
  const key = {
    request_identifier: String(filters._id),
    issued: filters.BP_ISSUE_DT1,
    tracking_id: filters.JURS_TRACKING_ID,
  }
  const expected = query(key.issued, key)
  if (
    !day(key.issued) ||
    !/^[1-9]\d{0,14}$/.test(key.request_identifier) ||
    input.captures.request_identifier !== key.request_identifier ||
    Object.keys(expected).some((k) => q[k]?.length !== 1 || q[k][0] !== expected[k][0])
  )
    throw invalidSourceRecord;
  const { r, address } = single(JSON.parse(await readCapture('permit')), key)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, data) {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', address)
  // HCD's occupancy field can also mean other readiness, such as final inspection.
  // It supports a completed status but does not identify a particular closing event.
  const ready = r.CO_ISSUE_DT1 != null && r.NO_OTHER_FORMS_OF_READINESS === 1
  const permit = r.JURS_TRACKING_ID
  await emit('property_improvement', {
    permit_number: permit,
    permit_issue_date: r.BP_ISSUE_DT1,
    improvement_status: ready ? 'Completed' : 'Permitted',
    improvement_type: 'ResidentialConstruction',
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('parcel', { parcel_identifier: r.APN })
  await emit('property', {
    parcel_identifier: r.APN,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    property_usage_type: 'Residential',
    structure_form: 'SingleFamilyDetached',
  })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await emit('file', {
    name: 'Tulare County building permit ' + permit + ' in California HCD APR Table A2',
    document_type: 'BuildingPermit',
    original_url:
      endpoint +
      '?' +
      Object.keys(expected)
        .map((k) => k + '=' + encodeURIComponent(expected[k][0]))
        .join('&'),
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
