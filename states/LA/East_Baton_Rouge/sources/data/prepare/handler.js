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

function parcel(id) {
  if (typeof id !== 'string' || !/^\d{3}-\d{4}-\d(?:-\d){0,2}$/.test(id) || !/[1-9]/.test(id))
    throw Error('Use a printed East Baton Rouge assessment number')
  return id.replaceAll('-', '').replace(/^0+/, '')
}

const url = 'https://data.brla.gov/resource/myfc-nh6n.json'
const query = (id) => ({
  assessment_no: [id],
  $limit: ['1000'],
  $order: ['tax_year DESC,unit_type,:id'],
})
function select(rows, id) {
  const pin = parcel(id)
  if (!Array.isArray(rows) || !rows.length || rows.length >= 1000)
    throw Error('Missing or truncated parish roll')
  const years = new Map()
  let site = null
  for (const a of rows) {
    if (
      a.assessment_no !== id ||
      a.assessment_no_new !== pin ||
      a.assessment_type !== 'REAL PROPERTY' ||
      !/^20\d\d$/.test(a.tax_year)
    )
      throw Error('Conflicting assessment or invalid year')
    const year = Number(a.tax_year)
    if (!years.has(year)) years.set(year, [])
    years.get(year).push(a)
    // Some editions omit the entire situs column. Compare every populated edition, including units.
    if (a.parcel_address != null) {
      const current = address(a.parcel_address)
      if (site && JSON.stringify(site) !== JSON.stringify(current))
        throw Error('Conflicting roll situs')
      site = current
    }
  }
  if (!site) throw Error('No property address on roll')
  const latest = [...years.keys()].sort((a, b) => b - a)
  function field(key) {
    for (const year of latest) {
      const values = [
        ...new Set(
          years
            .get(year)
            .map((a) => a[key]?.trim())
            .filter(Boolean),
        ),
      ]
      if (values.length > 1) throw Error('Conflicting ' + key)
      if (values.length) return values[0]
    }
    return null
  }
  return { id, site, years, field }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Only parcel_id is accepted')
  const id = input.parcel_id
  parcel(id)
  const reply = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (reply.status !== 200) throw Error('Open Data BR HTTP ' + reply.status)
  select(reply.json(), id)
  await tools.capture.save('source', reply)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
