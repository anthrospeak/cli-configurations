const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const suffix = {
  RD: 'Rd',
  ROAD: 'Rd',
  DRIVE: 'Dr',
  DR: 'Dr',
  ST: 'St',
  STREET: 'St',
  LN: 'Ln',
  LANE: 'Ln',
  WAY: 'Way',
  BLVD: 'Blvd',
  AVE: 'Ave',
  AV: 'Ave',
  AVENUE: 'Ave',
  CT: 'Ct',
  COURT: 'Ct',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  PL: 'Pl',
  PLACE: 'Pl',
  TRL: 'Trl',
  TRAIL: 'Trl',
  TER: 'Ter',
  TERRACE: 'Ter',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  PIKE: 'Pike',
  LOOP: 'Loop',
  XING: 'Xing',
  CV: 'Cv',
  PT: 'Pt',
  TRCE: 'Trce',
  RUN: 'Run',
  PATH: 'Path',
  SQ: 'Sq',
  WALK: 'Walk',
  RDG: 'Rdg',
  BND: 'Bnd',
}
const bad =
  /\b(?:UNAVAILABLE|UNADDRESSED|UNASSIGNED|UNKNOWN|UNK|UNNAMED|NONE|NULL|N\/?A|TBD|TBA|PENDING|TEST|PLACEHOLDER|VACANT|NOT (?:ASSIGNED|AVAILABLE)|NO ADDRESS|INVALID|UNDEFINED|UNDETERMINED)\b/
function site(value) {
  const raw = clean(value)
  const m =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9][A-Z0-9 '-]*?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)| (\d+[A-Z]?))?$/.exec(
      raw,
    )
  if (!m || bad.test(raw)) throw Error('Missing or invalid property address')
  const parts = m[2].split(' '),
    unit = m[3] || m[4] || null
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = suffix[parts.pop()]
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const name = parts.join(' ')
  if (
    !type ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BOX|BLDG|LOT|AND|OR|\d+)\b/.test(name) ||
    parts.some((p) => dir.test(p)) ||
    (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit))
  )
    throw Error('Ambiguous property address or unit')
  return {
    country_code: 'US',
    state_code: 'TN',
    county_name: 'Hamilton',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}

const layer =
  'https://services2.arcgis.com/OIAIimblRxPs0xxc/arcgis/rest/services/Permits_Permitted_to_Contractor/FeatureServer/0/query'
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms % 86400000 || ms > Date.now())
    throw Error('Invalid city permit date')
  return new Date(ms).toISOString().slice(0, 10)
}
function identity(a) {
  if (typeof a.permitnum !== 'string' || !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(a.permitnum))
    throw Error('Missing permit number')
  return { permitnum: a.permitnum, issueddate: day(a.issueddate) }
}
function dateOnly(d) {
  if (
    typeof d !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw Error('Expected calendar date')
  return Date.parse(d)
}
function selector(row) {
  const date = dateOnly(row.issueddate)
  if (
    Object.keys(row).sort().join() !== 'issueddate,permitnum' ||
    identity({ permitnum: row.permitnum, issueddate: date }).issueddate !== row.issueddate
  )
    throw Error('Expected an unchanged permit list row')
  return "permitnum='" + row.permitnum + "' AND issueddate=DATE '" + row.issueddate + "'"
}
function record(d, where) {
  if (d.error || d.exceededTransferLimit || d.features?.length !== 1)
    throw Error('Expected a unique Chattanooga permit')
  const a = d.features[0].attributes
  if (
    selector(identity(a)) !== where ||
    a.issuedyear !== new Date(a.issueddate).getUTCFullYear() ||
    a.issuedmonth !== new Date(a.issueddate).getUTCMonth() + 1
  )
    throw Error('Conflicting permit identity or issue date')
  const addr = site(a.originaladdress1),
    city = clean(a.originalcity),
    zip = clean(a.originalzip)
  if (
    clean(a.originalstate) !== 'TN' ||
    bad.test(city) ||
    !/^([A-Z][A-Z '-]+)$/.test(city) ||
    !/^37\d{3}$/.test(zip)
  )
    throw Error('Invalid original permit site')
  if (clean(a.originaladdress2)) {
    const unit = /^(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(
      clean(a.originaladdress2),
    )?.[1]
    if (
      !unit ||
      bad.test(unit) ||
      /^0+$/.test(unit) ||
      (addr.unit_identifier && addr.unit_identifier !== unit)
    )
      throw Error('Ambiguous unit')
    addr.unit_identifier = unit
  }
  return { a, addr: { ...addr, city_name: city, postal_code: zip } }
}
async function query(tools, where, fields, extra = {}) {
  const reply = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
      ...extra,
    },
  })
  if (reply.status !== 200) throw Error('Chattanooga permit service HTTP ' + reply.status)
  return reply
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || dateOnly(from) > dateOnly(to))
    throw Error('Only an inclusive date range is accepted')
  const end = new Date(dateOnly(to) + 86400000).toISOString().slice(0, 10)
  const where = "issueddate >= DATE '" + from + "' AND issueddate < DATE '" + end + "'"
  const rows = [],
    seen = new Set()
  let last = 0
  for (;;) {
    const data = (
      await query(tools, where, 'OBJECTID,permitnum,issueddate', {
        orderByFields: ['OBJECTID ASC'],
        resultRecordCount: ['1000'],
        resultOffset: [String(rows.length)],
      })
    ).json()
    if (data.error || !Array.isArray(data.features)) throw Error('Permit list unavailable')
    for (const { attributes: a } of data.features) {
      const row = identity(a)
      if (
        !Number.isSafeInteger(a.OBJECTID) ||
        a.OBJECTID <= last ||
        row.issueddate < from ||
        row.issueddate > to ||
        seen.has(row.permitnum)
      )
        throw Error('Unstable or conflicting permit list')
      seen.add(row.permitnum)
      last = a.OBJECTID
      rows.push(row)
    }
    if (!data.exceededTransferLimit) break
    if (!data.features.length) throw Error('Incomplete permit page')
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (!input || Object.keys(params || {}).length) throw Error('No permit overrides')
  const where = selector(input)
  const r = await query(tools, where, '*')
  record(r.json(), where)
  await tools.capture.save('permit', r)
}
