const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcel(v) {
  if (typeof v !== 'string' || !/^[A-Z0-9][A-Z0-9+-]{3,29}$/.test(v) || !/[1-9]/.test(v))
    throw Error('Invalid Marion parcel identifier')
  return v
}
function situs(line, second = '', city = '', zip = '') {
  let street = clean(line).toUpperCase().replace(/\./g, '')
  const unknown =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NONE|NULL|TBD|VACANT|REDACTED|CONFIDENTIAL|EXEMPT|NO ADDRESS|N\/A|UNK|UNAVAILABLE|NO SITUS|NO STREET|UNDETERMINED|UNDISCLOSED|UNDEFINED|INVALID|NOT AVAILABLE|NOT ASSIGNED|NOT APPLICABLE|NO LOCATION|NO SITE ADDRESS|UNADDRESSED|UNDEVELOPED|UNRATED|UNLOCATED|NOT PROVIDED|NOT KNOWN|NO ROAD|NO ADDRESS ASSIGNED|TO BE DETERMINED|NO NAME|NO PHYSICAL ADDRESS|WITHHELD)\b/
  city = clean(city).toUpperCase()
  zip = clean(zip)
  if (
    unknown.test(street) ||
    unknown.test(city) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^(?!00000|99999)\d{5}$/.test(zip))
  )
    throw Error('Invalid situs')
  let unit = null
  const u = /(?:^|\s)(?:(?:UNIT|APT|STE|SUITE|APARTMENT)\s+|#)\s*#?([A-Z0-9-]+)$/
  const extra = clean(second).toUpperCase()
  const onStreet = street.match(u)
  if (onStreet) {
    unit = onStreet[1]
    street = street.slice(0, onStreet.index)
  }
  if (extra) {
    const m = extra.match(u)
    if (unit || !m || m.index !== 0) throw Error('Conflicting or unsupported secondary address')
    unit = m[1]
  }
  if (unit && (unknown.test(unit) || !/[A-Z0-9]/.test(unit))) throw Error('Ambiguous unit')
  if (/#|\b(?:UNIT|APT|STE|SUITE|APARTMENT|BLDG|LOT|PO BOX)\b/.test(street) || !/^[A-Z0-9 '-]+$/.test(street))
    throw Error('Ambiguous street')
  const words = street.split(' '),
    number = words.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing street number')
  const dir = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && dir.test(words.at(-1)) ? words.pop() : null
  const long = {
    LANE: 'LN',
    ROAD: 'RD',
    PLACE: 'PL',
    COURSE: 'CRSE',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    STREET: 'ST',
    COURT: 'CT',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
  }
  const last = words.at(-1)
  const suffix =
    words.length > 1 &&
    'Ave Blvd Cir Ct Crse Dr Hwy Ln Loop Pl Pkwy Rd St Ter Trl Way Run Pass Sq Trce Path Xing Plz Gln'
      .split(' ')
      .find((k) => k.toUpperCase() === (long[last] || last))
  if (suffix) words.pop()
  if (
    !words.length ||
    /^(?:0+|NA|NONE|N A|TEST|TBD|TBA|NOT ON FILE)$/.test(words.join(' ')) ||
    words.some((w) => dir.test(w)) ||
    !/[A-Z1-9]/.test(words.join(''))
  )
    throw Error('Invalid street name')
  return {
    street_number: number,
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    county_name: 'Marion',
    state_code: 'FL',
    country_code: 'US',
  }
}
const url =
  'https://gis.marionfl.org/public/rest/services/Applications/EPL_PermitReport_5YR/MapServer/0/query'
const where = (id) => "PERMITNUMBER='" + id + "'"
function permitId(p) {
  if (
    typeof p.PERMITNUMBER !== 'string' ||
    !/^[A-Z0-9][A-Z0-9-]{2,49}$/.test(p.PERMITNUMBER) ||
    !/^Building Safety\b/.test(p.PERMIT_TYPE)
  )
    throw Error('Expected a Building Safety permit')
  return p.PERMITNUMBER
}
function values(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit query, narrow date range')
  return data.features.map((f) => f.attributes)
}
function permitAddress(p) {
  parcel(p.MAIN_PARCEL_NUMBER)
  let locality = clean(p.SITE_ADDRESS_LINE2).toUpperCase()
  const zip = locality.match(/\b(\d{5})$/)?.[1]
  if (zip) locality = locality.slice(0, -5).trim()
  const city = locality
    .replace(/\bFL(?:ORIDA)?$/, '')
    .trim()
    .replace(/,$/, '')
    .trim()
  if (/\b(?:FL|FLORIDA|UNIT|APT|STE)\b/.test(city)) throw Error('Ambiguous permit locality')
  return situs(p.SITE_ADDRESS_LINE1, '', city, zip)
}
// The county service publishes Eastern local calendar dates as epoch milliseconds.
// Current five-year report is entirely under the post-2007 US daylight saving rules.
function localDate(ms) {
  if (ms == null) return null
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2007, 0, 1)) throw Error('Invalid permit date')
  const y = new Date(ms).getUTCFullYear()
  const sunday = (m) => 1 + ((7 - new Date(Date.UTC(y, m, 1)).getUTCDay()) % 7)
  const summer = ms >= Date.UTC(y, 2, sunday(2) + 7, 7) && ms < Date.UTC(y, 10, sunday(10), 6)
  return new Date(ms - (summer ? 4 : 5) * 3600000).toISOString().slice(0, 10)
}
function range(from, to, params) {
  if (
    Object.keys(params || {}).length ||
    ![from, to].every(
      (x) =>
        typeof x === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(x) &&
        new Date(x).toISOString().slice(0, 10) === x,
    ) ||
    from > to
  )
    throw Error('Expected inclusive calendar dates only')
  return new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
}
async function query(tools, filter, fields) {
  const reply = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: { where: [filter], outFields: [fields], returnGeometry: ['false'], f: ['json'] },
  })
  if (reply.status !== 200) throw Error('Marion permits HTTP ' + reply.status)
  return { reply, rows: values(reply.json()) }
}
// MapServer SQL interprets date literals in the layer time zone (America/New_York).
export async function list({ from, to, params, tools }) {
  const end = range(from, to, params)
  const filter =
    "APPLYDATE >= DATE '" +
    from +
    "' AND APPLYDATE < DATE '" +
    end +
    "' AND PERMIT_TYPE LIKE 'Building Safety%'"
  const { rows } = await query(tools, filter, 'PERMITNUMBER,APPLYDATE,PERMIT_TYPE')
  const seen = new Set()
  return rows.map((p) => {
    const request_identifier = permitId(p),
      application_date = localDate(p.APPLYDATE)
    if (!application_date || application_date < from || application_date > to || seen.has(request_identifier))
      throw Error('Conflicting permit search result')
    seen.add(request_identifier)
    return { request_identifier, application_date }
  })
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(input).sort().join() !== 'application_date,request_identifier')
    throw Error('Expected only listed permit and application date')
  range(input.application_date, input.application_date, params)
  const id = input.request_identifier
  if (typeof id !== 'string' || !/^[A-Z0-9][A-Z0-9-]{2,49}$/.test(id)) throw Error('Invalid permit number')
  const { reply, rows } = await query(tools, where(id), '*')
  if (
    rows.length !== 1 ||
    permitId(rows[0]) !== id ||
    localDate(rows[0].APPLYDATE) !== input.application_date
  )
    throw Error('Missing or conflicting permit')
  permitAddress(rows[0])
  await tools.capture.save('record', reply)
}
