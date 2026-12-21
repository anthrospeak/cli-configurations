const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:0+ ADDRESS|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO NAME|N\/?A|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw Error('Conflicting units')
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Missing or ambiguous address')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'Orleans' } : {}),
    country_code: 'US',
  }
}

// Historical city Revenue map. Date fields are Central time with DST,
// while ArcGIS serializes each feature's timestamp in UTC milliseconds.
const url = 'https://maps.nola.gov/server/rest/services/Revenue/Revenue_Layers/MapServer/2/query'
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2018, 0, 1)) throw Error('Invalid issue timestamp')
  const year = new Date(ms).getUTCFullYear()
  const sunday = (month, week, hour) =>
    Date.UTC(
      year,
      month,
      (week - 1) * 7 + ((7 - new Date(Date.UTC(year, month, 1)).getUTCDay()) % 7) + 1,
      hour,
    )
  const start = sunday(2, 2, 8),
    end = sunday(10, 1, 7)
  return new Date(ms - 3600000 * (ms >= start && ms < end ? 5 : 6)).toISOString().slice(0, 10)
}
const work = {
  ACCS: 'Accessory Structure',
  RNVN: 'Renovation (Non-Structural)',
  RNVS: 'Renovation (Structural)',
  NEWC: 'New Construction',
  DEMI: 'Interior Demolition',
  DEMO: 'Demolition',
  POOL: 'Swimming Pool',
  REPR: 'Repair',
  RENO: 'Renovation (Structural or Non-structural)',
  ROOF: 'Residential Re-Roofing',
}
function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d\d-\d{5}-[A-Z]+$/.test(id) ||
    !Object.hasOwn(work, id.split('-')[2])
  )
    throw Error('Expected building permit number')
  return {
    where: ["NumString='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function checked(a, id) {
  query(id)
  if (
    a.NumString !== id ||
    work[id.split('-')[2]] !== a.PermitType ||
    !/^\d+$/.test(a.PrmtID) ||
    /^(?:\*+\s*)?TEST\b/i.test(a.Descr?.trim())
  )
    throw Error('Invalid building permit')
  return day(a.IssueDate)
}
function select(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Missing or ambiguous permit')
  const a = data.features[0].attributes,
    issue = checked(a, id),
    site = address(a.Address),
    desc = clean(a.Descr)
  if (/\b(?:APTS|SUITES|UNITS|BLDG)\b/.test(desc)) throw Error('Ambiguous scope')
  for (const m of desc.matchAll(
    /\b(?:APT|SUITE|STE|UNIT|APARTMENT|CONDO)\b\.?\s*#?\s*([A-Z]*\d+[A-Z0-9-]*|[A-Z])\b/g,
  )) {
    if (
      site.unit_identifier !== m[1] ||
      /^\s*(?:[&,/]|AND\b|THRU\b|TO \d)/.test(desc.slice(m.index + m[0].length))
    )
      throw Error('Conflicting unit evidence')
  }
  return { a, site, issue, desc }
}

async function get(tools, multiValueQueryString) {
  const r = await tools.http.request({ method: 'GET', url, multiValueQueryString })
  if (r.status !== 200) throw Error('Revenue layer HTTP ' + r.status)
  return r
}
export async function list({ from, to, params, tools }) {
  const valid = (s) =>
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    new Date(s).toISOString().slice(0, 10) === s
  if (Object.keys(params || {}).length || !valid(from) || !valid(to) || from > to)
    throw Error('Only inclusive dates accepted')
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const where =
    "IssueDate>=timestamp '" + from + " 00:00:00' AND IssueDate<timestamp '" + next + " 00:00:00'"
  const ids = new Set(),
    result = []
  for (let offset = 0; ; ) {
    const r = await get(tools, {
      where: [where],
      outFields: ['*'],
      orderByFields: ['IssueDate,OBJECTID'],
      returnGeometry: ['false'],
      resultOffset: [String(offset)],
      resultRecordCount: ['500'],
      f: ['json'],
    })
    const data = r.json()
    if (
      data.error ||
      !Array.isArray(data.features) ||
      (!data.features.length && data.exceededTransferLimit)
    )
      throw Error('Incomplete permit list')
    for (const { attributes: a } of data.features) {
      const id = a.NumString
      if (!Object.hasOwn(work, id?.split('-')[2]) || /^(?:\*+\s*)?TEST\b/i.test(a.Descr?.trim()))
        continue
      const date = checked(a, id)
      if (date < from || date > to || ids.has(id)) throw Error('Unexpected issue date or duplicate')
      ids.add(id)
      result.push({ request_identifier: id })
    }
    if (!data.exceededTransferLimit) return result
    offset += data.features.length
  }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'request_identifier' ||
    Object.keys(params || {}).length
  )
    throw Error('Original building permit listing required')
  const id = input.request_identifier,
    r = await get(tools, query(id))
  select(r.json(), id)
  await tools.capture.save('source', r)
}
