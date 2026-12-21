// Permit Sonoma. Informational use only. CC BY-ND 3.0, do not distribute modified data.
const services = { WEL: 'Well', SEP: 'Septic' }
const layer = (prefix) =>
  'https://socogis.sonomacounty.ca.gov/map/rest/services/OWTSPublic/Permit_Sonoma_' +
  services[prefix] +
  '_' +
  prefix +
  '_Permits/FeatureServer/0/query'
const keys = ['B1_ALT_ID', 'B1_FILE_DD', 'B1_APPL_STATUS']
function validDay(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}
function verify(a) {
  const id = a?.B1_ALT_ID
  if (
    typeof id !== 'string' ||
    !/^(WEL|SEP)\d{2}-\d{4}$/.test(id) ||
    !['Issued', 'Finaled'].includes(a.B1_APPL_STATUS) ||
    !Number.isSafeInteger(a.B1_FILE_DD) ||
    a.B1_FILE_DD <= 0 ||
    ![7, 8].includes(new Date(a.B1_FILE_DD).getUTCHours())
  )
    throw invalidSourceRecord;
  return id.slice(0, 3)
}
function paramsFor(id) {
  return { where: ["B1_ALT_ID='" + id + "'"], outFields: ['*'], returnGeometry: ['false'], f: ['json'] }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
function detail(data) {
  const records = rows(data)
  if (records.length !== 1) throw Error('Missing or ambiguous permit')
  const a = records[0],
    prefix = verify(a)
  if (
    a.B1_PER_TYPE !== services[prefix] ||
    a.B1_PER_SUB_TYPE !== 'Permit' ||
    a.B1_PRIMARY_PAR_FLG !== 'Y' ||
    typeof a.B1_PARCEL_NBR !== 'string' ||
    !/^(?!000-000-000)\d{3}-\d{3}-\d{3}$/.test(a.B1_PARCEL_NBR)
  )
    throw invalidSourceRecord;
  const match = /^([^,]+), ([A-Z][A-Z '-]+), CA (9\d{4}(?:-\d{4})?)$/.exec(clean(a.Situs_Address))
  if (!match || invalid.test(match[2])) throw Error('Missing permit site')
  const address = {
    ...street(match[1], null),
    city_name: match[2],
    county_name: 'Sonoma',
    country_code: 'US',
    state_code: 'CA',
    postal_code: match[3].slice(0, 5),
    plus_four_postal_code: match[3].slice(6) || null,
  }
  return { a, prefix, address }
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/
function street(text, separateUnit) {
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)?.[1],
    separate = clean(separateUnit)
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const records = input.captures.captures,
    req = records[0]?.request
  const { a, address, prefix } = detail(JSON.parse(await readCapture('permit')))
  const expected = paramsFor(a.B1_ALT_ID),
    q = req?.multiValueQueryString
  if (
    records.length !== 1 ||
    records[0].name !== 'permit' ||
    req.method !== 'GET' ||
    req.url !== layer(prefix) ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    throw invalidSourceRecord;
  const improvement = {
    permit_number: a.B1_ALT_ID,
    application_received_date: new Date(a.B1_FILE_DD).toISOString().slice(0, 10),
    improvement_type: prefix === 'WEL' ? 'WellPermit' : 'Plumbing',
    improvement_status: a.B1_APPL_STATUS === 'Finaled' ? 'Completed' : 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  // The status-change timestamp is not labeled as an issue or completion date.
  const text = clean(a.B1_WORK_DESC)
  const actions = [
    ['Replacement', /\bREPLAC(?:E|EMENT)\b/],
    ['Repair', /\bREPAIR\b/],
    ['Remove', /\b(?:DESTRUCT|DESTRUCTION|ABANDON)\b/],
    ['New', /\bNEW\b/],
  ]
  const matches = actions.filter(([, re]) => re.test(text))
  if (matches.length === 1) improvement.improvement_action = matches[0][0]
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  for (const [name, value] of Object.entries({
    property_improvement: improvement,
    parcel: { parcel_identifier: a.B1_PARCEL_NBR },
    normalized_address: address,
  })) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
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
