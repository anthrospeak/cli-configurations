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

// City of New Orleans Safety & Permits BLDS export, CC0.
const url = 'https://data.nola.gov/resource/72f9-bi28.json'
const types = {
  ACCS: 'GeneralBuilding',
  BRAC: 'GeneralBuilding',
  DEMO: 'Demolition',
  DEMI: 'Demolition',
  ERPR: 'Electrical',
  SERV: 'Electrical',
  ESGN: 'Electrical',
  EVCH: 'Electrical',
  EVIN: 'Electrical',
  EVAC: 'Electrical',
  EGEN: 'Electrical',
  ETMP: 'Electrical',
  LOOP: 'Electrical',
  FGAS: 'GasInstallation',
  HVAC: 'MechanicalHVAC',
  MECH: null,
  NEWC: 'GeneralBuilding',
  PLMB: 'Plumbing',
  RNVN: 'GeneralBuilding',
  RNVS: 'GeneralBuilding',
  RENO: 'GeneralBuilding',
  REPR: 'GeneralBuilding',
  ROOF: 'Roofing',
  SOLR: 'Solar',
  SAPP: 'Solar',
  POOL: 'PoolSpaInstallation',
  RDRV: 'DrivewayPermit',
  RSTC: 'RightOfWayPermit',
  SATT: null,
  SBIL: null,
  HOOD: null,
  SMCL: null,
}
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3})?$/.test(s) ||
    new Date(s.slice(0, 10)).toISOString().slice(0, 10) !== s.slice(0, 10)
  )
    throw Error('Invalid permit date')
  return s.slice(0, 10)
}
function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d\d-\d{5}-[A-Z0-9]+$/.test(id) ||
    !Object.hasOwn(types, id.split('-')[2])
  )
    throw Error('Expected permit number')
  return { permitnum: [id], $limit: ['2'] }
}
function check(a, id) {
  query(id)
  if (
    a.permitnum !== id ||
    a.publisher !== 'City of New Orleans' ||
    a.permittype !== id.split('-')[2] ||
    !a.permittypedesc ||
    a.permittypedesc !== a.workclass
  )
    throw Error('Conflicting city permit')
  return date(a.issuedate)
}
function select(rows, id) {
  if (!Array.isArray(rows) || rows.length !== 1) throw Error('Expected one permit')
  const a = rows[0],
    issue = check(a, id),
    applied = a.applieddate ? date(a.applieddate) : null,
    closed = a.completedate ? date(a.completedate) : null
  if (
    /^(?:\*+\s*)?TEST\b/i.test(a.description?.trim()) ||
    (applied && applied > issue) ||
    (closed && issue > closed) ||
    !a.statuscurrent ||
    /void|duplicate|withdrawn|denied/i.test(a.statuscurrent)
  )
    throw Error('Invalid issuance or status')
  if (
    clean(a.originalcity) !== 'NEW ORLEANS' ||
    a.originalstate !== 'LA' ||
    !/^701\d\d$/.test(a.originalzip) ||
    !a.originaladdress1 ||
    (a.pin != null &&
      (typeof a.pin !== 'string' || !/^(?:[1-9]\d{7}|[1-9]\d[\dW]\d{6})$/.test(a.pin)))
  )
    throw Error('Invalid property address or PIN')
  const site = address(a.originaladdress1, clean(a.originalcity), a.originalzip)
  const desc = clean(a.description)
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
  if (a.fee != null && !/^\d+(?:\.\d\d?)?$/.test(a.fee)) throw Error('Invalid fee')
  return { site, a, issue, applied, closed, desc }
}

async function get(tools, multiValueQueryString) {
  const r = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (r.status !== 200) throw Error('NOLA permits HTTP ' + r.status)
  return r
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || date(from) !== from || date(to) !== to || from > to)
    throw Error('Only inclusive dates accepted')
  const result = [],
    seen = new Set()
  for (let offset = 0; ; offset += 1000) {
    const rows = (
      await get(tools, {
        $where: ["issuedate BETWEEN '" + from + "T00:00:00' AND '" + to + "T23:59:59.999'"],
        $order: ['issuedate,permitnum,:id'],
        $limit: ['1000'],
        $offset: [String(offset)],
      })
    ).json()
    if (!Array.isArray(rows)) throw Error('Invalid permit page')
    for (const a of rows) {
      if (
        !Object.hasOwn(types, a.permittype) ||
        /^(?:\*+\s*)?TEST\b/i.test(a.description?.trim()) ||
        /void|duplicate|withdrawn|denied/i.test(a.statuscurrent)
      )
        continue
      const id = a.permitnum,
        issued = check(a, id)
      if (issued < from || issued > to || seen.has(id))
        throw Error('Unexpected issue date or duplicate permit')
      seen.add(id)
      result.push({ request_identifier: id })
    }
    if (rows.length < 1000) return result
  }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'request_identifier' ||
    Object.keys(params || {}).length
  )
    throw Error('Original listing required')
  const id = input.request_identifier,
    r = await get(tools, query(id))
  select(r.json(), id)
  await tools.capture.save('source', r)
}
