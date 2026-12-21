const endpoint = 'https://data.ca.gov/api/3/action/datastore_search'
const resource = 'fe505d9b-8c36-42ba-ba30-08bc4f34e022'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function day(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function query(date, key) {
  const filters = { CNTY_NAME: 'Fresno', JURIS_NAME: 'FRESNO', BP_ISSUE_DT1: date }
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
        r.CNTY_NAME !== 'Fresno' ||
        r.JURIS_NAME !== 'FRESNO' ||
        r.BP_ISSUE_DT1 !== date ||
        !Number.isSafeInteger(r._id) ||
        r._id <= 0,
    )
  )
    throw Error('Incomplete or mismatched HCD permit search')
  return d.records
}
// Only a single issued Fresno building permit qualifies. Ignore planning IDs,
// multi-permit totals and other jurisdictions' tracking-number conventions.
function identify(r) {
  if (
    r.NO_BUILDING_PERMITS !== 1 ||
    !/^B\d\d-\d{5}(?:, P\d\d-\d{5})?$/.test(r.JURS_TRACKING_ID) ||
    !['SFD', 'SFA', 'ADU', '2-4', '5+'].includes(r.UNIT_CAT)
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
function street(text) {
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|E|S|W|NE|NW|SE|SW) )?([A-Z0-9.' -]+?) (AVE|ST|BLVD|DR|LN|CT|PL|WAY|TER|RD|CIR|PKWY|TRL|HWY)(?:,? (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(text),
    )
  if (
    !match ||
    !/[A-Z]/.test(match[3]) ||
    /\b(?:UNIT|BLDG|APT|STE|SUITE|LOT|UNKNOWN|VACANT|UNASSIGNED|UNNAMED|NONE|NULL|TBD|NO ADDRESS|PRIVATE|UNK|BOX|REDACTED|VARIOUS|MULTIPLE|TEST|X+)\b/.test(
      match[3],
    ) ||
    /^(?:0+|UNKNOWN|TBD|NONE|NULL|X+)$/.test(match[5])
  )
    throw Error('Missing or ambiguous permit street')
  return {
    street_number: match[1],
    street_pre_directional_text: match[2] || null,
    street_name: match[3],
    street_suffix_type: match[4][0] + match[4].slice(1).toLowerCase(),
    street_post_directional_text: null,
    unit_identifier: match[5] || null,
  }
}
function site(r) {
  const raw = street(r.STREET_ADDRESS)
  const std = /^(.+), ([A-Z][A-Z '-]*), CALIFORNIA, (9\d{4})(?:-(\d{4}))?$/.exec(
    clean(r.STD_ADDRESS),
  )
  if (
    !std ||
    /^(?:NO CITY ASSIGNED|UNKNOWN|NONE|NULL|TBD|UNASSIGNED)$/.test(std[2]) ||
    std[3] === '99999' ||
    JSON.stringify(raw) !== JSON.stringify(street(std[1]))
  )
    throw Error('Reported and standardized permit site disagree')
  for (const value of [r.PROJECT_NAME, r.NOTES]) {
    for (const m of clean(value).matchAll(/\b(?:UNIT|APT|SUITE|STE)\s*#?\s*(\d+[A-Z]?)\b/g))
      if (m[1] !== raw.unit_identifier) throw Error('Conflicting project unit')
  }
  if (
    r.APN != null &&
    r.APN !== '' &&
    (typeof r.APN !== 'string' || !/^(?!00000000)\d{8}[A-Z]{0,2}$/.test(r.APN))
  )
    throw Error('Ambiguous current parcel')
  return {
    ...raw,
    city_name: std[2],
    county_name: 'Fresno',
    state_code: 'CA',
    country_code: 'US',
    postal_code: std[3],
    plus_four_postal_code: std[4] || null,
    route_number: null,
  }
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
      if (seen.has(key.tracking_id.split(',')[0])) throw Error('Duplicate Fresno building permit')
      seen.add(key.tracking_id.split(',')[0])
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
    !/^B\d\d-\d{5}(?:, P\d\d-\d{5})?$/.test(input.tracking_id)
  )
    throw Error('Expected unmodified HCD list row')
  const res = await search(tools, input.issued, input)
  single(res.json(), input)
  await tools.capture.save('permit', res)
}
