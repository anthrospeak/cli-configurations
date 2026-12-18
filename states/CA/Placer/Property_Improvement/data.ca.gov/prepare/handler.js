const endpoint = 'https://data.ca.gov/api/3/action/datastore_search'
const resource = 'fe505d9b-8c36-42ba-ba30-08bc4f34e022'
const clean = value => String(value ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const validDate = date => typeof date === 'string' && /^20\d\d-\d\d-\d\d$/.test(date) &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
const building = number => typeof number === 'string' && /^BLD\d{2}-\d{5}$/.test(number)

function query(date, key) {
  const filters = { CNTY_NAME: 'Placer', JURIS_NAME: 'PLACER COUNTY', BP_ISSUE_DT1: date }
  if (key) {
    filters._id = Number(key.request_identifier)
    filters.JURS_TRACKING_ID = key.permit_number
  }
  return { resource_id: [resource], filters: [JSON.stringify(filters)], limit: [key ? '2' : '1000'] }
}

function records(data, date) {
  const page = data.result
  if (!validDate(date) || data.success !== true || page?.resource_id !== resource ||
      !Array.isArray(page.records) || page.total !== page.records.length ||
      page.records.some(r => r.CNTY_NAME !== 'Placer' || r.JURIS_NAME !== 'PLACER COUNTY' ||
        r.BP_ISSUE_DT1 !== date || !Number.isSafeInteger(r._id) || r._id <= 0))
    throw Error('Incomplete or conflicting HCD results')
  return page.records
}

const invalid = /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|NOT PROVIDED|NOT AVAILABLE|NOT APPLICABLE|UNSPECIFIED|NO SITUS|UNK|TBD|TBA|NA|N A|NONE|NULL|NO ADDRESS|NO STREET|NO CITY|UNDETERMINED|MULTIPLE|VARIOUS|VACANT|PLACEHOLDER|TEST|REDACTED|INVALID|PO BOX|P O BOX|XXX+)\b/
function street(line) {
  const m = /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|NE|SW|SE) )?([A-Z0-9 '-]+?) (DR|DRIVE|RD|ROAD|CT|COURT|WAY|WY|ST|STREET|LN|LANE|PL|PLACE|CIR|CIRCLE|AVE|AVENUE|BLVD|TER|HWY|PKWY|TRL|LOOP|RDG|RIDGE|PATH)(?: (N|E|S|W|NW|NE|SW|SE))?(?: (?:#\s*|(?:UNIT|STE|APT|SUITE|SPACE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || invalid.test(line) || !/[A-Z]/.test(m[3]) || /^0+$/.test(m[6]) ||
      /\b(?:UNIT|SUITE|STE|APT|BLDG|SPACE|LOT|AND|OR|N|S|E|W|NW|SW|NE|SE)\b|\b(?:ST|AVE|DR|RD|CT|LN|WAY|WY) \d/.test(m[3]))
    throw Error('Unresolved permit street or unit')
  const types = { DRIVE:'Dr', ROAD:'Rd', COURT:'Ct', WY:'Way', STREET:'St', LANE:'Ln', PLACE:'Pl', CIRCLE:'Cir', AVENUE:'Ave', RIDGE:'Rdg' }
  return {
    street_number: m[1], street_pre_directional_text: m[2] ?? null, street_name: m[3],
    street_suffix_type: types[m[4]] ?? m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] ?? null, unit_identifier: m[6] ?? null,
  }
}

function site(r) {
  const raw = /^([^,]+)(?:, ([A-Z][A-Z '-]*))?$/.exec(clean(r.STREET_ADDRESS))
  if (!raw || (raw[2] && invalid.test(raw[2]))) throw Error('Missing or invalid permit address')
  const base = street(raw[1])
  const std = /^([^,]+), ([A-Z][A-Z '-]*), CALIFORNIA, (9[0-6]\d{3})(?:-(\d{4}))?$/.exec(clean(r.STD_ADDRESS))
  if (clean(r.STD_ADDRESS) && (!std || invalid.test(std[2]) || (raw[2] && raw[2] !== std[2]) ||
      JSON.stringify(street(std[1])) !== JSON.stringify(base)))
    throw Error('Conflicting reported and standardized permit address')
  for (const label of [r.PROJECT_NAME, r.NOTES]) {
    for (const m of clean(label).matchAll(/\b(?:UNIT|APT|STE|SUITE|SPACE)\s*#?\s*([A-Z]*\d+[A-Z0-9-]*|[A-Z])\b/g))
      if (m[1] !== base.unit_identifier) throw Error('Conflicting project unit')
  }
  if (r.APN != null && r.APN !== '' && (typeof r.APN !== 'string' ||
      !/^\d{3}-\d{3}-\d{3}-\d{3}$/.test(r.APN) || /^[0-]+$/.test(r.APN)))
    throw Error('Invalid or ambiguous current APN')
  return {
    ...base, route_number: null, city_name: raw[2] ?? std?.[2] ?? null,
    county_name: 'Placer', state_code: 'CA', country_code: 'US',
    postal_code: std?.[3] ?? null, plus_four_postal_code: std?.[4] ?? null,
  }
}

// Table A2 counts units, not instruments. Restrict to a single unit with one explicit BLD number.
function identify(r) {
  if (!building(r.JURS_TRACKING_ID) || r.NO_BUILDING_PERMITS !== 1 ||
      !['SFD', 'SFA', 'ADU', '2 to 4', '5+', 'MH'].includes(r.UNIT_CAT) ||
      !validDate(r.BP_ISSUE_DT1) || r.YEAR !== Number(r.BP_ISSUE_DT1.slice(0, 4))) return null
  if (r.CO_ISSUE_DT1 != null && (!validDate(r.CO_ISSUE_DT1) || r.CO_ISSUE_DT1 < r.BP_ISSUE_DT1 ||
      r.NO_OTHER_FORMS_OF_READINESS !== 1))
    throw Error('Invalid readiness date')
  return { request_identifier: String(r._id), permit_number: r.JURS_TRACKING_ID, issued: r.BP_ISSUE_DT1 }
}

function single(data, key) {
  const rows = records(data, key.issued)
  if (rows.length !== 1) throw Error('Missing or duplicate permit')
  const r = rows[0], actual = identify(r)
  if (!actual || Object.keys(actual).some(k => key[k] !== actual[k])) throw Error('Permit identity mismatch')
  return { r, address: site(r) }
}

async function search(tools, date, key) {
  const res = await tools.http.request({ url: endpoint, method: 'GET', multiValueQueryString: query(date, key) })
  if (res.status !== 200) throw Error('HCD permit search HTTP ' + res.status)
  return res
}

export async function list({ from, to, params, tools, ...extra }) {
  if (!validDate(from) || !validDate(to) || from > to || Object.keys(params ?? {}).length || Object.keys(extra).length)
    throw Error('Expected only an inclusive range of issuance dates')
  const rows = [], seen = new Set()
  let total = 0
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10)
    const results = records((await search(tools, date)).json(), date)
    total += results.length
    for (const r of results) {
      const key = identify(r)
      if (!key) continue
      if (seen.has(key.permit_number) || seen.has(key.request_identifier)) throw Error('Duplicate HCD listing')
      seen.add(key.permit_number)
      seen.add(key.request_identifier)
      try { site(r) } catch { continue }
      rows.push(key)
    }
  }
  return { rows, portal_total: total, listed_count: rows.length }
}

export async function fetch({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).sort().join() !== 'issued,permit_number,request_identifier' ||
      Object.keys(params ?? {}).length || !validDate(input.issued) || !building(input.permit_number) ||
      typeof input.request_identifier !== 'string' || !/^[1-9]\d{0,14}$/.test(input.request_identifier))
    throw Error('Expected an unmodified Placer HCD listing')
  const res = await search(tools, input.issued, input)
  single(res.json(), input)
  await tools.capture.save('permit', res)
}
