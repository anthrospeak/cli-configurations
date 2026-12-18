const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO NAME|N\/?A|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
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
    ...(county ? { county_name: 'East Baton Rouge' } : {}),
    country_code: 'US',
  }
}

const url = 'https://data.brla.gov/resource/7fq7-8j7r.json'
const query = (id) => ({ permitid: [id], $limit: ['1000'] })
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d(?:T00:00:00\.000)?$/.test(s) ||
    new Date(s.slice(0, 10)).toISOString().slice(0, 10) !== s.slice(0, 10)
  )
    throw Error('Invalid permit date')
  return s.slice(0, 10)
}
const work = [
  [/^Re-Roof /, 'Roofing', 'Replacement'],
  [/^Generator Permit /, 'Electrical'],
  [/^Electrical Permit /, 'Electrical'],
  [/^Plumbing Permit /, 'Plumbing'],
  [/^Mechanical Permit /, 'MechanicalHVAC'],
  [/^Gas Test Permit /, 'GasInstallation'],
  [/^Fence Permit /, 'Fencing'],
  [/^Window Replacement /, 'ExteriorOpeningsAndFinishes', 'Replacement'],
  [/^Solar Permit /, 'Solar'],
  [/^Demolition Permit /, 'Demolition', 'Remove'],
  [/^Existing Bldg - (?:Addition|Remodel with Addition)/, 'BuildingAddition', 'Addition'],
  [/^Existing Bldg - Remodel Only /, 'GeneralBuilding', 'Alteration'],
  [/^New Building Permit \(R\)$/, 'ResidentialConstruction', 'New'],
  [/^New Building (?:Permit|\(Shell Only\)) \(C\)$/, 'CommercialConstruction', 'New'],
  [/^Swimming Pool /, 'PoolSpaInstallation'],
  [/^Driveway Permit /, 'DrivewayPermit'],
  [/^Structure Moving /, 'StructureMove'],
  [/^(?:Manufactured|Manuf )\(HUD\)/, 'MobileHomeRV'],
  [/^(?:Small Lot Grading|Land Clearing|Parking Lot) Permit/, 'SiteDevelopment'],
  [
    /^(?:Special Foundation Permit|Accessory Structure|Interior Shell Buildout) /,
    'GeneralBuilding',
  ],
  [
    /^(?:Occupancy Permit|Commercial Occupancy|Change in Occupancy\/Use Classification|Sign Permit|Cell Tower|Security Camera|Temporary Construction Trailer|Small Cell Unit)/,
    null,
  ],
]
function classification(a) {
  return work.find(([pattern]) => pattern.test(a.permittype))
}
function validId(id) {
  if (typeof id !== 'string' || !/^\d+$/.test(id) || /^0+$/.test(id))
    throw Error('Invalid permit ID')
}
function select(rows, id) {
  validId(id)
  if (!Array.isArray(rows) || !rows.length || rows.length >= 1000)
    throw Error('Missing or truncated permit')
  // Each contractor can generate a row. Only combine rows for the same permit.
  const identity = (row) =>
    JSON.stringify(
      Object.keys(row)
        .filter((k) => !['contractorname', 'contractoraddress'].includes(k))
        .sort()
        .map((k) => [k, row[k]]),
    )
  if (rows.some((r) => identity(r) !== identity(rows[0]))) throw Error('Conflicting permit details')
  const a = rows[0],
    kind = classification(a)
  if (
    a.permitid !== id ||
    a.parishname !== 'East Baton Rouge' ||
    a.state1 !== 'LA' ||
    typeof a.permitnumber !== 'string' ||
    !/^\d[\dA-Z-]*$/.test(a.permitnumber) ||
    /^0+$/.test(a.permitnumber) ||
    !kind
  )
    throw Error('Conflicting permit identity or scope')
  const city = clean(a.city1),
    zip = clean(a.zip)
  if (
    !/^(?:707|708)\d{2}(?:-\d{4})?$/.test(zip) ||
    clean(a.address) !== [clean(a.streetaddress), city, 'LA', zip].join(' ')
  )
    throw Error('Invalid or conflicting full address')
  // Older records may put the suite in the scope instead of streetaddress.
  const description = clean(a.projectdescription)
  const markers = [
    ...description.matchAll(/\b(?:SUITE|STE|UNIT|APT|APARTMENT|CONDO)\.?\s*#?\s*([A-Z0-9-]+)\b/g),
  ].filter((m) => /^(?:SUITE|STE|UNIT|APT|APARTMENT|CONDO)\b/.test(m[0]))
  const units = new Set()
  for (const m of markers) {
    const rest = description.slice(m.index + m[0].length)
    if (
      !/^(?:[A-Z]|[A-Z]*\d+[A-Z0-9]*)$/.test(m[1]) ||
      /^\s*(?:[&,/]|AND\b|THRU\b|TO \d)/.test(rest)
    )
      throw Error('Ambiguous project unit')
    units.add(m[1])
  }
  if (units.size > 1 || /\b(?:UNITS|SUITES|APTS|BLDG)\b/.test(description))
    throw Error('Unresolved project units')
  const site = address(a.streetaddress, city, zip, [...units][0])
  const issue = date(a.issueddate),
    applied = a.creationdate ? date(a.creationdate) : null
  if (applied && applied > issue) throw Error('Application after issue')
  if (a.permitfee != null && !/^\d+(?:\.\d{1,2})?$/.test(a.permitfee))
    throw Error('Invalid permit fee')
  return { a, site, kind, issue, applied, contractors: rows.map((r) => r.contractorname) }
}

async function get(tools, multiValueQueryString) {
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (response.status !== 200) throw Error('Open Data BR HTTP ' + response.status)
  return response
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || date(from) !== from || date(to) !== to || from > to)
    throw Error('Expected only inclusive dates')
  const ids = new Map(),
    result = []
  for (let offset = 0; ; offset += 1000) {
    const reply = await get(tools, {
      $where: ["issueddate BETWEEN '" + from + "T00:00:00' AND '" + to + "T23:59:59.999'"],
      $order: ['issueddate,permitid,:id'],
      $limit: ['1000'],
      $offset: [String(offset)],
    })
    const rows = reply.json()
    if (!Array.isArray(rows)) throw Error('Unexpected list')
    for (const a of rows) {
      const id = a.permitid
      validId(id)
      if (
        date(a.issueddate) < from ||
        date(a.issueddate) > to ||
        a.parishname !== 'East Baton Rouge'
      )
        throw Error('Invalid or duplicate listing')
      const identity = JSON.stringify([
        a.permitnumber,
        a.permittype,
        a.issueddate,
        a.address,
        a.streetaddress,
      ])
      if (ids.has(id)) {
        if (ids.get(id) !== identity) throw Error('Conflicting listed permit')
        continue
      }
      ids.set(id, identity)
      if (classification(a)) result.push({ request_identifier: id })
    }
    if (rows.length < 1000) break
  }
  return result
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'request_identifier' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected original permit listing')
  const id = input.request_identifier
  validId(id)
  const reply = await get(tools, query(id))
  select(reply.json(), id)
  await tools.capture.save('source', reply)
}
