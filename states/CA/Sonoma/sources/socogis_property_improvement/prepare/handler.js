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
    throw Error('Invalid date')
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
    throw Error('Invalid permit filing')
  return id.slice(0, 3)
}
function paramsFor(id) {
  return { where: ["B1_ALT_ID='" + id + "'"], outFields: ['*'], returnGeometry: ['false'], f: ['json'] }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit response')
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
    throw Error('Inconsistent permit or parcel')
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
async function query(tools, prefix, multiValueQueryString) {
  const response = await tools.http.request({ url: layer(prefix), method: 'GET', multiValueQueryString })
  if (response.status !== 200) throw Error('Permit Sonoma HTTP ' + response.status)
  return response
}
export async function list({ from, to, params, tools, ...extra }) {
  if (Object.keys(extra).length || Object.keys(params || {}).length || validDay(from) > validDay(to))
    throw Error('Only the filing date range is accepted')
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const where =
    "B1_FILE_DD >= DATE '" +
    from +
    "' AND B1_FILE_DD < DATE '" +
    next +
    "' AND B1_APPL_STATUS IN ('Issued','Finaled') AND B1_PRIMARY_PAR_FLG='Y' AND B1_PER_SUB_TYPE='Permit'"
  const result = [],
    seen = new Set()
  for (const prefix of Object.keys(services)) {
    const reply = await query(tools, prefix, {
      where: [where],
      outFields: [keys.join(',')],
      orderByFields: ['B1_FILE_DD,B1_ALT_ID'],
      returnGeometry: ['false'],
      f: ['json'],
    })
    for (const a of rows(reply.json())) {
      const day = new Date(a.B1_FILE_DD).toISOString().slice(0, 10)
      if (
        verify(a) !== prefix ||
        Object.keys(a).length !== keys.length ||
        seen.has(a.B1_ALT_ID) ||
        day < from ||
        day > to
      )
        throw Error('Unexpected permit list row')
      seen.add(a.B1_ALT_ID)
      result.push(a)
    }
  }
  return { rows: result, listed_count: result.length, portal_total: result.length }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(params || {}).length ||
    Object.keys(input).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(input, k))
  )
    throw Error('Use only the unchanged permit row')
  const prefix = verify(input)
  const reply = await query(tools, prefix, paramsFor(input.B1_ALT_ID))
  const { a } = detail(reply.json())
  if (keys.some((k) => a[k] !== input[k])) throw Error('Changed permit filing')
  await tools.capture.save('permit', reply)
}
