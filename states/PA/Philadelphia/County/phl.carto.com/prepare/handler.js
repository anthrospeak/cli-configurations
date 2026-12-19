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

const url = 'https://phl.carto.com/api/v2/sql'
function rows(data) {
  check(
    !data.error && Array.isArray(data.rows) && data.total_rows === data.rows.length,
    'Invalid CARTO response',
  )
  return data.rows
}

function opaSite(r) {
  const address = site(r.location, r.unit, r.zip_code)
  const expected = [
    clean(r.house_number) + clean(r.suffix),
    clean(r.street_direction),
    clean(r.street_name),
    clean(r.street_designation),
  ]
    .filter(Boolean)
    .join(' ')
  const base = [
    address.street_number,
    address.street_pre_directional_text,
    address.street_name,
    address.street_suffix_type,
  ]
    .filter(Boolean)
    .join(' ')
    .toUpperCase()
  // OPA state_code can describe an out-of-state mailing address. It is not a situs check.
  check(expected === base, 'Conflicting OPA address fields')
  return address
}

function parcel(data, id) {
  const list = rows(data)
  check(
    account(id) && list.length === 1 && list[0].parcel_number === id,
    'Missing or conflicting OPA account',
  )
  const r = list[0]
  return { r, address: opaSite(r) }
}

// Both endpoints are the City's OPA Properties and Assessment History release.
// Request only this account's own annual schedule, never a tax year inferred from a timestamp.
const scheduleQuery = (id) => ({
  q: ["SELECT * FROM assessments WHERE parcel_number='" + id + "' ORDER BY year DESC"],
})
function schedule(data, id) {
  const list = rows(data)
  check(
    list.length && new Set(list.map((x) => x.year)).size === list.length,
    'Missing or repeated assessment year',
  )
  for (const t of list) {
    check(
      t.parcel_number === id &&
        /^20\d\d$/.test(t.year) &&
        [t.taxable_land, t.taxable_building, t.exempt_land, t.exempt_building, t.market_value].every(
          (n) => Number.isFinite(n) && n >= 0,
        ),
      'Missing or conflicting annual values',
    )
    check(
      Math.abs(t.taxable_land + t.taxable_building + t.exempt_land + t.exempt_building - t.market_value) <
        0.01,
      'Inconsistent market value',
    )
  }
  return list
}

const query = (id) => ({
  q: [
    "SELECT p.*, ST_X(p.the_geom) AS lng, ST_Y(p.the_geom) AS lat, (SELECT count(*) FROM opa_properties_public AS d WHERE d.book_and_page=p.book_and_page) AS instrument_accounts FROM opa_properties_public AS p WHERE p.parcel_number='" +
      id +
      "'",
  ],
})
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

function selector(input, params) {
  check(
    input &&
      !Array.isArray(input) &&
      Object.keys(input).join() === 'parcel_id' &&
      account(input.parcel_id) &&
      !Object.keys(params ?? {}).length,
    'Expected only a nine-digit OPA parcel_id',
  )
  return input.parcel_id
}

async function request(tools, query) {
  const res = await tools.http.request({ url, method: 'GET', multiValueQueryString: query })
  check(res.status === 200, 'Philadelphia service returned HTTP ' + res.status)
  return res
}

export async function fetch({ input, params, tools }) {
  const id = selector(input, params)
  const response = await request(tools, query(id))
  parcel(response.json(), id)
  await tools.capture.save('record', response)

  const history = await request(tools, scheduleQuery(id))
  schedule(history.json(), id)
  await tools.capture.save('history', history)
}
