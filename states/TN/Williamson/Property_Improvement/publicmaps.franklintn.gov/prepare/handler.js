const layer =
  'https://publicmaps.franklintn.gov/arcgis/rest/services/Maps/BuildingPermits/MapServer/1/query'
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'ADDRKEY,Issue_Date,Permit_Num' ||
    typeof row.Permit_Num !== 'string' ||
    !/^\d{1,12}$/.test(row.Permit_Num) ||
    typeof row.ADDRKEY !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.ADDRKEY) ||
    typeof row.Issue_Date !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.Issue_Date) ||
    new Date(row.Issue_Date).toISOString() !== row.Issue_Date
  )
    throw Error('Expected one unchanged Franklin list record')
}
function identity(r) {
  if (!Number.isSafeInteger(r.ADDRKEY) || !Number.isSafeInteger(r.Issue_Date) || r.Issue_Date <= 0)
    throw Error('Missing permit address key or issue date')
  const row = {
    Permit_Num: r.Permit_Num,
    ADDRKEY: String(r.ADDRKEY),
    Issue_Date: new Date(r.Issue_Date).toISOString(),
  }
  check(row)
  return row
}
function where(row) {
  return (
    "Permit_Num='" +
    row.Permit_Num +
    "' AND ADDRKEY=" +
    row.ADDRKEY +
    " AND Issue_Date >= DATE '" +
    row.Issue_Date.slice(0, 10) +
    "' AND Issue_Date < DATE '" +
    new Date(Date.parse(row.Issue_Date) + 86400000).toISOString().slice(0, 10) +
    "'"
  )
}
function detail(data, row) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected a unique Franklin permit')
  const r = data.features[0].attributes,
    observed = identity(r)
  if (
    Object.keys(observed).some((k) => observed[k] !== row[k]) ||
    r.Permit_Type !== 'Building' ||
    r.Year !== Number(row.Issue_Date.slice(0, 4)) ||
    !r.Street_Num?.trim() ||
    !r.Street_Name?.trim()
  )
    throw Error('Conflicting Franklin permit evidence')
  return r
}

const suffix = {
  DRIVE: 'Dr',
  DR: 'Dr',
  ROAD: 'Rd',
  RD: 'Rd',
  WAY: 'Way',
  STREET: 'St',
  ST: 'St',
  LANE: 'Ln',
  LN: 'Ln',
  COURT: 'Ct',
  CT: 'Ct',
  AVENUE: 'Ave',
  AVE: 'Ave',
  AV: 'Ave',
  BOULEVARD: 'Blvd',
  BLVD: 'Blvd',
  CIRCLE: 'Cir',
  CIR: 'Cir',
  COVE: 'Cv',
  CV: 'Cv',
  HIGHWAY: 'Hwy',
  HWY: 'Hwy',
  PIKE: 'Pike',
  PARKWAY: 'Pkwy',
  PKWY: 'Pkwy',
  TRAIL: 'Trl',
  TRL: 'Trl',
  TERRACE: 'Ter',
  TER: 'Ter',
  PLACE: 'Pl',
  PL: 'Pl',
  PASS: 'Pass',
  LOOP: 'Loop',
  POINT: 'Pt',
  PT: 'Pt',
  TRACE: 'Trce',
  TRCE: 'Trce',
  RUN: 'Run',
  RIDGE: 'Rdg',
  RDG: 'Rdg',
  PATH: 'Path',
  BEND: 'Bnd',
  WALK: 'Walk',
  SQUARE: 'Sq',
  SQ: 'Sq',
  PLZ: 'Plz',
  ROW: 'Row',
  VW: 'Vw',
  BND: 'Bnd',
  GLN: 'Gln',
  FALLS: 'Fls',
  HILL: 'Hl',
  HL: 'Hl',
  GRN: 'Grn',
  CROSSING: 'Xing',
  XING: 'Xing',
}
const dirs = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  N: 'N',
  S: 'S',
  E: 'E',
  W: 'W',
  NE: 'NE',
  SE: 'SE',
  NW: 'NW',
  SW: 'SW',
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function site(r) {
  const number = clean(r.Street_Num),
    name = clean(r.Street_Name),
    type = suffix[clean(r.SUFFIX)]
  const pre = clean(r.Pre_Direction),
    post = clean(r.Post_Direction)
  const unit = clean(r.Unit_Num).replace(/^(?:(?:APT|STE|SUITE|UNIT) |# ?)/, '')
  const zip = clean(r.ZIP)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|NO ADDRESS|NOT ASSIGNED|NONE|NULL|NA|TBD|UNNAMED|PENDING|VACANT|TEST|UNAVAILABLE|WITHHELD|REDACTED|INVALID|LOT|BOX|BLDG|SUITE|UNIT|STE|APT)\b/.test(
      name,
    ) ||
    !type ||
    (pre && !dirs[pre]) ||
    (post && !dirs[post]) ||
    (zip && !/^37\d{3}$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit)) ||
    /^(?:0+|NA|TBD|UNKNOWN|NONE|NULL|UNIT|STE|SUITE|APT|UNK)$/.test(unit)
  )
    throw Error('Missing or ambiguous Franklin permit site')
  for (const note of [clean(r.Location), clean(r.Comments)]) {
    const start = /^(\d+[A-Z]?)\s+([A-Z][A-Z '-]*?)\s+([A-Z]+)\b/.exec(note)
    if (start && start[1] !== number && note.includes(' ' + name + ' '))
      throw Error('Permit number conflict')
    if (
      start &&
      suffix[start[3]] &&
      (start[1] !== number ||
        start[2] !== [pre, name].filter(Boolean).join(' ') ||
        suffix[start[3]] !== type)
    )
      throw Error('Permit street conflict')
    for (const m of note.matchAll(
      /\b(?:STE|SUITE|APT|UNIT)\.?\s+(?:#\s*)?([A-Z]?\d+[A-Z]?(?:-[A-Z0-9]+)?|[A-Z])\b/g,
    ))
      if (m[1] !== unit) throw Error('Permit unit conflict')
  }
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: dirs[pre] || null,
    street_post_directional_text: dirs[post] || null,
    unit_identifier: unit || null,
    city_name: null,
    state_code: 'TN',
    country_code: 'US',
    county_name: 'Williamson',
    postal_code: zip || null,
    plus_four_postal_code: null,
    route_number: null,
  }
}

async function request(tools, query) {
  const r = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: { ...query, returnGeometry: ['false'], f: ['json'] },
  })
  if (r.status !== 200) throw Error('Franklin HTTP ' + r.status)
  return r
}
export async function list({ from, to, params = {}, tools, ...other }) {
  if (
    Object.keys(other).length ||
    Object.keys(params).length ||
    from > to ||
    [from, to].some(
      (d) =>
        typeof d !== 'string' ||
        !/^\d{4}-\d\d-\d\d$/.test(d) ||
        new Date(d).toISOString().slice(0, 10) !== d,
    )
  )
    throw Error('Expected issue dates only')
  const rows = [],
    seen = new Set()
  for (let day = from; day <= to; ) {
    const next = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
    // Franklin publishes naive calendar timestamps. Match the service DATE boundaries.
    const range = "Issue_Date >= DATE '" + day + "' AND Issue_Date < DATE '" + next + "'"
    let offset = 0,
      last = -1
    for (;;) {
      const reply = await request(tools, {
        where: [range],
        outFields: ['OBJECTID,Permit_Num,ADDRKEY,Issue_Date'],
        orderByFields: ['OBJECTID ASC'],
        resultOffset: [String(offset)],
        resultRecordCount: ['500'],
      })
      const data = reply.json()
      if (data.error || !Array.isArray(data.features)) throw Error('Invalid permit search')
      for (const { attributes: r } of data.features) {
        const row = identity(r)
        if (
          !Number.isSafeInteger(r.OBJECTID) ||
          r.OBJECTID <= last ||
          row.Issue_Date.slice(0, 10) !== day ||
          seen.has(where(row))
        )
          throw Error('Duplicate, unstable or out-of-range permit')
        last = r.OBJECTID
        seen.add(where(row))
        rows.push(row)
      }
      if (!data.exceededTransferLimit) break
      if (!data.features.length) throw Error('Incomplete permit page')
      offset += data.features.length
    }
    day = next
  }
  return { rows, listed_count: rows.length, truncated: false }
}
export async function fetch({ input, tools, params = {}, ...other }) {
  if (Object.keys(other).length || Object.keys(params).length)
    throw Error('Expected only permit list row')
  check(input)
  const reply = await request(tools, { where: [where(input)], outFields: ['*'] })
  site(detail(reply.json(), input))
  await tools.capture.save('permit', reply)
}
