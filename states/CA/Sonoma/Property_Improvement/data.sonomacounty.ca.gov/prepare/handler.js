// Permit Sonoma publishes two independent series. Never combine their fields.
// Construction lists by issue day. Fire rebuilding lists by opening day
// and admits only records that have already reached Issued or Finaled.
const series = [
  {
    url: 'https://data.sonomacounty.ca.gov/resource/88ms-k5e7.json',
    key: 'file_number',
    date: 'issued',
    status: 'status',
    type: 'application_type',
    parcel: 'assessors_parcel_number',
  },
  {
    url: 'https://data.sonomacounty.ca.gov/resource/652y-5ihx.json',
    key: 'record_id',
    date: 'date_opened',
    status: 'permit_status',
    type: 'record_type',
    parcel: 'parcel_number',
  },
]
function day(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Expected calendar date')
  return s
}
function date(s) {
  if (typeof s !== 'string' || !s.endsWith('T00:00:00.000')) throw Error('Expected Sonoma permit timestamp')
  return day(s.slice(0, 10))
}
function listing(r, s) {
  const number = r[s.key],
    status = r[s.status]
  if (
    typeof number !== 'string' ||
    !/^[A-Z]{3,6}\d{2}-\d{4,6}(?:\.[A-Z0-9]+)?$/.test(number) ||
    !['Issued', 'Finaled'].includes(status)
  )
    throw Error('Invalid permit number or status')
  date(r[s.date])
  return { [s.key]: number, [s.date]: r[s.date], [s.status]: status }
}
function exact(a, b) {
  return (
    !!a &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(b).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]))
  )
}
function check(records, s) {
  if (!Array.isArray(records) || records.length !== 1) throw Error('Expected a unique permit')
  const r = records[0]
  listing(r, s)
  if (
    typeof r[s.parcel] !== 'string' ||
    !/^(?!000-000-000)\d{3}-\d{3}-\d{3}$/.test(r[s.parcel]) ||
    !r[s.type]
  )
    throw Error('Missing permit parcel or type')
  if (s === series[1] && r.status === 'Withdrawn') throw Error('Withdrawn rebuilding record')
  return r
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
function site(r, s) {
  if (s === series[0])
    return {
      ...street(r.address, null),
      city_name: null,
      county_name: 'Sonoma',
      state_code: 'CA',
      country_code: 'US',
      postal_code: null,
      plus_four_postal_code: null,
    }
  const m = /^([^,]+), ([A-Z][A-Z '-]+), CA (9\d{4}(?:-\d{4})?)$/.exec(clean(r.situs_address))
  if (!m || invalid.test(m[2])) throw Error('Missing or ambiguous rebuilding situs')
  return {
    ...street(m[1], null),
    city_name: m[2],
    county_name: 'Sonoma',
    state_code: 'CA',
    country_code: 'US',
    postal_code: m[3].slice(0, 5),
    plus_four_postal_code: m[3].slice(6) || null,
  }
}
async function get(tools, s, multiValueQueryString) {
  const r = await tools.http.request({ url: s.url, method: 'GET', multiValueQueryString })
  if (r.status !== 200) throw Error('Permit Sonoma HTTP ' + r.status)
  return r
}
export async function list({ from, to, tools, params, ...extra }) {
  if (Object.keys(params || {}).length || Object.keys(extra).length || day(from) > day(to))
    throw Error('Only from and to dates accepted')
  const rows = [],
    seen = new Set()
  for (const s of series) {
    const where =
      s.date +
      " between '" +
      from +
      "T00:00:00.000' and '" +
      to +
      "T00:00:00.000' AND " +
      s.status +
      " IN ('Issued','Finaled')"
    const response = await get(tools, s, {
      $where: [where],
      $order: [s.date + ',' + s.key],
      $select: [[s.key, s.date, s.status].join(',')],
      $limit: ['5000'],
    })
    const data = response.json()
    if (!Array.isArray(data) || data.length >= 5000) throw Error('Incomplete list, narrow date range')
    for (const r of data) {
      const row = listing(r, s),
        d = date(row[s.date]),
        key = s.key + row[s.key]
      if (!exact(r, row) || d < from || d > to || seen.has(key))
        throw Error('Invalid or duplicate list entry')
      seen.add(key)
      rows.push(r)
    }
  }
  return { rows, portal_total: rows.length, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  const s = series.find((s) => input && Object.hasOwn(input, s.key))
  if (!s || Object.keys(params || {}).length || !exact(input, listing(input, s)))
    throw Error('Use only the unchanged Permit Sonoma list row')
  const response = await get(tools, s, { [s.key]: [input[s.key]] })
  const r = check(response.json(), s)
  if (!exact(input, listing(r, s))) throw Error('Conflicting permit listing')
  site(r, s)
  await tools.capture.save('permit', response)
}
