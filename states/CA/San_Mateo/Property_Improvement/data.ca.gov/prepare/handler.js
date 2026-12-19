const endpoint = 'https://data.ca.gov/api/3/action/datastore_search'
const resource = 'fe505d9b-8c36-42ba-ba30-08bc4f34e022'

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
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate)
  )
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
function address(parts, city, zip) {
  if (!/^[A-Z][A-Z '-]+$/.test(city) || invalid.test(city) || !/^94\d{3}(?:-\d{4})?$/.test(zip))
    throw Error('Missing or invalid situs locality')
  return {
    ...parts,
    city_name: city,
    county_name: 'San Mateo',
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
  const filters = { CNTY_NAME: 'San Mateo', JURIS_NAME: 'SAN MATEO COUNTY', BP_ISSUE_DT1: date }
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
        r.CNTY_NAME !== 'San Mateo' ||
        r.JURIS_NAME !== 'SAN MATEO COUNTY' ||
        r.BP_ISSUE_DT1 !== date ||
        !Number.isSafeInteger(r._id) ||
        r._id <= 0,
    )
  )
    throw Error('Incomplete or mismatched HCD permit search')
  return d.records
}
// Only a single issued San Mateo building permit qualifies. Ignore planning IDs,
// multi-permit totals and other jurisdictions' tracking-number conventions.
function identify(r) {
  if (
    r.NO_BUILDING_PERMITS !== 1 ||
    !/^BLD20\d{2}-\d{5}$/.test(r.JURS_TRACKING_ID) ||
    r.UNIT_CAT !== 'SFD'
  )
    return null
  if (
    !day(r.BP_ISSUE_DT1) ||
    !Number.isInteger(r.YEAR) ||
    Number(r.BP_ISSUE_DT1.slice(0, 4)) !== r.YEAR
  )
    return null
  if (r.CO_ISSUE_DT1 != null && (!day(r.CO_ISSUE_DT1) || r.CO_ISSUE_DT1 < r.BP_ISSUE_DT1))
    throw Error('Inconsistent occupancy date')
  return {
    request_identifier: String(r._id),
    tracking_id: r.JURS_TRACKING_ID,
    issued: r.BP_ISSUE_DT1,
  }
}

function site(r) {
  if (typeof r.APN !== 'string' || !/^(?!0{9}|9{9})\d{9}$/.test(r.APN))
    throw Error('Missing or ambiguous permit APN')
  // The reported line may include city, state and a ZIP with an empty extension.
  // Never drop an intervening unit, parcel or lot when comparing it to HCD's site.
  const reported = /^([^,]+)(?:, ([A-Z][A-Z '-]+), CA(?: (NULL|94\d{3}(?:-\d{4})?))?)?$/.exec(
    clean(r.STREET_ADDRESS),
  )
  const std = /^([^,]+), ([A-Z][A-Z '-]+), CALIFORNIA, (94\d{3}(?:-\d{4})?)$/.exec(
    clean(r.STD_ADDRESS),
  )
  if (!reported || !std || (reported[2] && reported[2] !== std[2]))
    throw Error('Missing or conflicting permit site')
  const zip = reported[3]?.replace(/-0000$/, '')
  const normalizedZip = std[3].replace(/-0000$/, '')
  if (
    zip &&
    zip !== 'NULL' &&
    (zip.slice(0, 5) !== normalizedZip.slice(0, 5) ||
      (zip.length > 5 && normalizedZip.length > 5 && zip !== normalizedZip))
  )
    throw Error('Conflicting permit ZIP')
  const raw = street(reported[1])
  if (JSON.stringify(raw) !== JSON.stringify(street(std[1])))
    throw Error('Conflicting reported and standardized sites')
  for (const value of [r.PROJECT_NAME, r.NOTES]) {
    for (const m of clean(value).matchAll(
      /\b(?:UNIT|APT|SUITE|STE|SPACE|SPC)\s*#?\s*(\d+[A-Z]?)\b/g,
    ))
      if (m[1] !== raw.unit_identifier) throw Error('Conflicting project unit')
  }
  return address(raw, std[2], zip?.length > 5 ? zip : normalizedZip)
}
function single(data, key) {
  const rows = read(data, key.issued)
  if (rows.length !== 1) throw Error('Missing or duplicate building permit')
  const r = rows[0],
    actual = identify(r)
  if (!actual || Object.keys(actual).some((k) => actual[k] !== key[k]))
    throw Error('Building permit identity mismatch')
  return { r, address: site(r) }
}
async function search(tools, date, key) {
  const res = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(date, key),
  })
  if (res.status !== 200) throw Error('HCD permit HTTP ' + res.status)
  return res
}
export async function list({ from, to, params, tools }) {
  if (!day(from) || !day(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Expected inclusive issue dates only')
  const rows = [],
    seen = new Set()
  let source_count = 0,
    omitted = 0
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10)
    const result = read((await search(tools, date)).json(), date)
    source_count += result.length
    for (const r of result) {
      const key = identify(r)
      if (!key) {
        omitted++
        continue
      }
      if (seen.has(key.tracking_id)) throw Error('Duplicate San Mateo building permit')
      seen.add(key.tracking_id)
      try {
        site(r)
      } catch {
        omitted++
        continue
      }
      rows.push(key)
    }
  }
  return { rows, portal_total: source_count, listed_count: rows.length, omitted }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'issued,request_identifier,tracking_id' ||
    Object.keys(params ?? {}).length ||
    !day(input.issued) ||
    typeof input.request_identifier !== 'string' ||
    !/^[1-9]\d{0,14}$/.test(input.request_identifier) ||
    typeof input.tracking_id !== 'string' ||
    !/^BLD20\d{2}-\d{5}$/.test(input.tracking_id)
  )
    throw Error('Expected unmodified HCD list row')
  const res = await search(tools, input.issued, input)
  single(res.json(), input)
  await tools.capture.save('permit', res)
}
