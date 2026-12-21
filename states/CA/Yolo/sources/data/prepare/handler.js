// California HCD APR Table A2, jurisdiction-reported housing production.
const endpoint = 'https://data.ca.gov/api/3/action/datastore_search'
const resource = 'fe505d9b-8c36-42ba-ba30-08bc4f34e022'
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function day(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function query(date, key) {
  const filters = { CNTY_NAME: 'Yolo', BP_ISSUE_DT1: date }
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
function read(payload, date) {
  const d = payload.result
  if (
    payload.success !== true ||
    d?.resource_id !== resource ||
    !Array.isArray(d.records) ||
    d.total_was_estimated === true ||
    d.total !== d.records.length ||
    d.records.some(
      (r) =>
        r.CNTY_NAME !== 'Yolo' ||
        r.BP_ISSUE_DT1 !== date ||
        !Number.isSafeInteger(r._id) ||
        r._id <= 0,
    ) ||
    new Set(d.records.map((r) => r._id)).size !== d.records.length
  )
    throw Error('Incomplete or conflicting Yolo permit data')
  return d.records
}
// Local tracking IDs also include project names, addresses and planning numbers.
// Accept only identifiable building records for one permitted unit in the issue year's APR.
function identify(r) {
  const id = r.JURS_TRACKING_ID
  const format = {
    'YOLO COUNTY': /^BR\d{2}-\d{3}$/,
    WOODLAND: /^BLDG-\d{2}-\d{5}$/,
    DAVIS: /^BP#\d{2}-\d{3,5}$/,
  }
  if (
    typeof id !== 'string' ||
    !Object.hasOwn(format, r.JURIS_NAME) ||
    !format[r.JURIS_NAME].test(id) ||
    r.NO_BUILDING_PERMITS !== 1 ||
    !day(r.BP_ISSUE_DT1) ||
    r.YEAR !== Number(r.BP_ISSUE_DT1.slice(0, 4)) ||
    !['SFD', 'SFA', 'ADU', 'MH', '2 to 4', '5+'].includes(r.UNIT_CAT)
  )
    return null
  if (
    r.CO_ISSUE_DT1 != null &&
    (!day(r.CO_ISSUE_DT1) || r.CO_ISSUE_DT1 < r.BP_ISSUE_DT1 || r.NO_OTHER_FORMS_OF_READINESS !== 1)
  )
    throw Error('Occupancy conflicts with permit date')
  return { request_identifier: String(r._id), issued: r.BP_ISSUE_DT1, tracking_id: id }
}
function currentParcel(r) {
  const apn = r.APN
  if (apn == null || apn === '') return null
  if (typeof apn !== 'string') throw Error('Expected textual current APN')
  // County reports sometimes omit the initial zero. The assessment suffix is separate.
  let id
  if (r.JURIS_NAME === 'YOLO COUNTY' && /^[1-9]\d{7}$/.test(apn)) id = '0' + apn
  else if (/^\d{3}-\d{3}-\d{3}(?:-000)?$/.test(apn)) id = apn.split('-').slice(0, 3).join('')
  else if (/^\d{9}$/.test(apn)) id = apn
  if (!id || /^0+$|^9+$|^09{8}$/.test(id)) throw Error('Ambiguous current parcel')
  return id
}
const placeholder =
  /\b(UNINCORPORATED|YOLO COUNTY|NO ADDRESS|NO NAME|NOT AVAILABLE|NOT ASSIGNED|NOT APPLICABLE|NO SITUS|NO STREET|NO CITY|UNKNOWN|UNK|NONE|NULL|NA|VACANT|UNASSIGNED|UNNAMED|UNAVAILABLE|REDACTED|MULTIPLE|VARIOUS|TBD|TEST|X+)\b/
function street(value) {
  const suffix = {
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    COURT: 'CT',
    DRIVE: 'DR',
    LANE: 'LN',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    ROAD: 'RD',
    STREET: 'ST',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  }
  let line = text(value).replace(/\./g, '')
  const marker = /(?:,? (?:#\s*|(?:APT|UNIT|STE|SUITE|SPACE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?))$/.exec(
    line,
  )
  const unit = marker?.[1] || null
  if (marker) line = line.slice(0, marker.index)
  if (placeholder.test(line) || (unit && (placeholder.test(unit) || /^(0+|\d+-\d+)$/.test(unit))))
    throw Error('Placeholder permit address')
  line = line.replace(
    /\b(AVENUE|BOULEVARD|CIRCLE|COURT|DRIVE|LANE|PLACE|PARKWAY|ROAD|STREET|TERRACE|TRAIL)$/,
    (word) => suffix[word],
  )
  const route = /^([1-9]\d{0,5}) ((?:COUNTY ROAD|CR|HWY) (\d+[A-Z]?))$/.exec(line)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|E|S|W|NE|NW|SW|SE) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PARK)$/.exec(
      line,
    )
  if (
    /^9{5,} /.test(line) ||
    (!route &&
      (!m ||
        !/[A-Z]/.test(m[3]) ||
        /^\d+ |\b(?:N|E|S|W|NE|NW|SW|SE|LOT|UNIT|APT|SUITE|STE|BLDG|SPACE|BOX|AND|AT)\b|\b(?:ST|RD|AVE|DR|LN|PL|CT) \d/.test(
          m[3],
        )))
  )
    throw Error('Invalid permit street')
  return {
    street_number: route ? route[1] : m[1],
    street_name: route ? route[2] : m[3],
    street_pre_directional_text: m?.[2] || null,
    street_post_directional_text: null,
    street_suffix_type: route ? null : m[4][0] + m[4].slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: route?.[3] || null,
  }
}
function site(r) {
  const std = /^(.+), ([A-Z][A-Z '-]*), CALIFORNIA, (95\d{3})(?:-(\d{4}))?$/.exec(
    text(r.STD_ADDRESS),
  )
  if (!std || std[2].length < 2 || placeholder.test(std[2]) || std[4] === '0000')
    throw Error('Missing standardized site')
  const reported = street(r.STREET_ADDRESS)
  if (JSON.stringify(reported) !== JSON.stringify(street(std[1])))
    throw Error('Inconsistent reported and standardized permit address or unit')
  for (const value of [r.PROJECT_NAME, r.NOTES]) {
    for (const match of text(value).matchAll(
      /\b(?:UNIT|APT|STE|SUITE|SPACE)(?:\s*#\s*|\s+)([A-Z0-9-]+)\b/g,
    )) {
      if (match[1] !== reported.unit_identifier) throw Error('Conflicting project unit')
    }
  }
  return {
    ...reported,
    city_name: std[2],
    county_name: 'Yolo',
    state_code: 'CA',
    country_code: 'US',
    postal_code: std[3],
    plus_four_postal_code: std[4] || null,
  }
}
function validKey(key) {
  if (
    !key ||
    Array.isArray(key) ||
    Object.keys(key).sort().join() !== 'issued,request_identifier,tracking_id' ||
    !day(key.issued) ||
    typeof key.request_identifier !== 'string' ||
    !/^([1-9]\d{0,14})$/.test(key.request_identifier) ||
    typeof key.tracking_id !== 'string' ||
    !/^(?:BR\d{2}-\d{3}|BLDG-\d{2}-\d{5}|BP#\d{2}-\d{3,5})$/.test(key.tracking_id)
  )
    throw Error('Expected unmodified Yolo permit list row')
}
function single(data, key) {
  const rows = read(data, key.issued)
  if (rows.length !== 1) throw Error('Missing or duplicate permit')
  const r = rows[0],
    actual = identify(r)
  if (!actual || Object.keys(actual).some((k) => actual[k] !== key[k]))
    throw Error('Permit identity mismatch')
  return { r, address: site(r), parcel: currentParcel(r) }
}
async function search(tools, date, key) {
  const res = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(date, key),
  })
  if (res.status !== 200) throw Error('HCD HTTP ' + res.status)
  return res
}
export async function list({ from, to, params, tools }) {
  if (!day(from) || !day(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Expected inclusive issue dates only')
  const rows = [],
    seen = new Set()
  let total = 0,
    unsupported = 0,
    ambiguous = 0
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10)
    const records = read((await search(tools, date)).json(), date)
    total += records.length
    for (const r of records) {
      const key = identify(r)
      if (!key) {
        unsupported++
        continue
      }
      if (seen.has(key.tracking_id)) throw Error('Duplicate Yolo permit')
      seen.add(key.tracking_id)
      try {
        site(r)
        currentParcel(r)
      } catch {
        ambiguous++
        continue
      }
      rows.push(key)
    }
  }
  const gaps = []
  if (unsupported)
    gaps.push(unsupported + ' outside supported building ID, unit count or report year')
  if (ambiguous) gaps.push(ambiguous + ' ambiguous or missing address, unit or parcel')
  return { rows, portal_total: total, listed_count: rows.length, gaps }
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('No permit parameters')
  validKey(input)
  const res = await search(tools, input.issued, input)
  single(res.json(), input)
  await tools.capture.save('permit', res)
}
