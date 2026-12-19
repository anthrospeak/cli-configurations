function check(ok, message) {
  if (!ok) throw new Error(message)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const account = (v) => typeof v === 'string' && /^(?!0{9})\d{9}$/.test(v)
const unknown =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|VACANT|UNAVAILABLE|UNDEFINED|NONE|NULL|NO ADDRESS|NO SITUS|MISSING|PLACEHOLDER|NA|NOT ASSIGNED|NOT AVAILABLE|REDACTED|TBD|PENDING|WITHHELD|NO NAME)\b/
function site(raw, unit, zip) {
  const m = /^([1-9]\d*[A-Z]?(?:-\d+[A-Z]?)?) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
    clean(raw),
  )
  check(m && !unknown.test(m[2]), 'Missing or placeholder property street')
  const words = m[2].split(' ')
  const pre = words.length >= 3 && /^(N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  const tail = words.pop()
  const suffix =
    'St Ave Blvd Rd Dr Pkwy Ter Ln Way Pl Ct Cir Sq Aly Pike Hwy Walk Trl Row Plz Path Mews Mall Cres Pass Grn Run Park'
      .split(' ')
      .find((x) => x.toUpperCase() === tail)
  const name = words.join(' ')
  check(
    suffix &&
      /^[A-Z0-9 '-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|STE|SUITE|BLDG|AND|ADDRESS|BOX|N|S|E|W)\b|\b(?:ST|AVE|RD|DR|BLVD) \d/.test(name),
    'Ambiguous street',
  )
  const u = clean(unit) || m[3] || null
  check(
    !u ||
      (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(u) && !/^0+$/.test(u) && !unknown.test(u) && (!m[3] || m[3] === u)),
    'Conflicting unit',
  )
  const z = /^(191\d{2})(?:-?(\d{4}))?$/.exec(clean(zip))
  check(!clean(zip) || z, 'Invalid situs ZIP')
  return {
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_suffix_type: suffix,
    street_post_directional_text: null,
    unit_identifier: u,
    city_name: null,
    county_name: 'Philadelphia',
    state_code: 'PA',
    country_code: 'US',
    postal_code: z?.[1] || null,
    plus_four_postal_code: z?.[2] || null,
    route_number: null,
  }
}

function day(s) {
  check(
    typeof s === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(s) &&
      s >= '1700-01-01' &&
      s < '2100-01-01' &&
      !['1899-12-30', '1900-01-01', '1970-01-01'].includes(s) &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    'Invalid calendar date',
  )
  return s
}

const url = 'https://phl.carto.com/api/v2/sql'
function rows(data) {
  check(
    !data.error && Array.isArray(data.rows) && data.total_rows === data.rows.length,
    'Invalid CARTO response',
  )
  return data.rows
}

const types = {
  Building: 'GeneralBuilding',
  'Residential Building': 'ResidentialConstruction',
  Electrical: 'Electrical',
  Demolition: 'Demolition',
  'Fire Suppression': 'FireProtectionSystem',
  Mechanical: 'MechanicalHVAC',
  Plumbing: 'Plumbing',
  'Site / Utility Permit': 'SiteDevelopment',
  'General Permit Minor': 'GeneralBuilding',
}
const issued = "to_char(permitissuedate AT TIME ZONE 'America/New_York','YYYY-MM-DD')"
function key(row) {
  check(
    typeof row?.permitnumber === 'string' &&
      /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(row.permitnumber) &&
      /\d/.test(row.permitnumber),
    'Invalid L&I permit number',
  )
  return { permit_number: row.permitnumber, issued: day(row.issue_day) }
}
function query(k) {
  return {
    q: [
      'SELECT *, ' +
        issued +
        " AS issue_day, to_char(permitcompleteddate AT TIME ZONE 'America/New_York','YYYY-MM-DD') AS close_day FROM permits WHERE permitnumber='" +
        k.permit_number +
        "' AND " +
        issued +
        "='" +
        k.issued +
        "'",
    ],
  }
}
function permit(data, k) {
  const records = rows(data),
    r = records[0]
  check(
    records.length === 1 &&
      Object.hasOwn(types, r.permittype) &&
      key(r).permit_number === k.permit_number &&
      r.issue_day === k.issued,
    'Missing, ambiguous or conflicting permit',
  )
  check(!clean(r.unit_type) || clean(r.unit_num), 'Missing permit unit')
  const unit = clean(r.unit_num).replace(/^#\s*/, '')
  check(!clean(r.unit_num) || unit, 'Empty permit unit')
  const address = site(r.address, unit, r.zip)
  // Check the published Eastern calendar days against the original UTC timestamps.
  for (const [time, local] of [
    [r.permitissuedate, r.issue_day],
    [r.permitcompleteddate, r.close_day],
  ]) {
    if (!time && !local) continue
    const ms = Date.parse(time)
    check(
      Number.isFinite(ms) &&
        [4, 5].some((h) => new Date(ms - h * 3600000).toISOString().slice(0, 10) === local),
      'Conflicting permit timestamp',
    )
  }
  if (r.close_day) check(day(r.close_day) >= r.issue_day, 'Completion before issue')
  return { r, address }
}

async function request(tools, query) {
  const res = await tools.http.request({ url, method: 'GET', multiValueQueryString: query })
  check(res.status === 200, 'Philadelphia service returned HTTP ' + res.status)
  return res
}

export async function list({ from, to, params, tools }) {
  check(
    !Object.keys(params ?? {}).length &&
      day(from) <= day(to) &&
      Date.parse(to) - Date.parse(from) <= 30 * 86400000,
    'Expected only issue dates, up to 31 days',
  )
  const kinds = Object.keys(types)
    .map((t) => "'" + t + "'")
    .join(',')
  const q = {
    q: [
      'SELECT permitnumber, ' +
        issued +
        " AS issue_day, permittype FROM permits WHERE permitissuedate >= DATE '" +
        from +
        "'::timestamp AT TIME ZONE 'America/New_York' AND permitissuedate < (DATE '" +
        to +
        "' + 1)::timestamp AT TIME ZONE 'America/New_York' AND permittype IN (" +
        kinds +
        ') ORDER BY permitissuedate, permitnumber',
    ],
  }
  const result = rows((await request(tools, q)).json()).map((r) => {
    const k = key(r)
    check(
      k.issued >= from && k.issued <= to && Object.hasOwn(types, r.permittype),
      'Unexpected permit in issue window',
    )
    return k
  })
  check(
    new Set(result.map((k) => k.permit_number)).size === result.length,
    'Duplicate permit numbers in window',
  )
  return result
}
export async function fetch({ input, params, tools }) {
  check(
    input &&
      !Array.isArray(input) &&
      Object.keys(input).sort().join() === 'issued,permit_number' &&
      !Object.keys(params ?? {}).length,
    'Expected only the unchanged permit list row',
  )
  const k = key({ permitnumber: input.permit_number, issue_day: input.issued })
  const response = await request(tools, query(k))
  permit(response.json(), k)
  await tools.capture.save('record', response)
}
