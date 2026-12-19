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

const kinds = ['DEED', 'SHERIFF DEED', "SHERIFF'S DEED"]
function query(id) {
  return {
    q: [
      "SELECT r.*, ST_X(r.the_geom) AS lng, ST_Y(r.the_geom) AS lat FROM rtt_summary AS r WHERE opa_account_num='" +
        id +
        "' AND document_type IN ('DEED','SHERIFF DEED','SHERIFF''S DEED') ORDER BY document_date DESC NULLS LAST, document_id DESC",
    ],
  }
}
function transfers(data, id) {
  const list = rows(data)
  check(
    account(id) && list.length && new Set(list.map((x) => String(x.document_id))).size === list.length,
    'Missing or duplicate DOR deeds',
  )
  let address
  for (const x of list) {
    check(
      x.opa_account_num === id &&
        kinds.includes(x.document_type) &&
        /^[1-9]\d*$/.test(String(x.document_id)) &&
        x.discrepancy !== true,
      'Conflicting DOR deed',
    )
    const a = site(x.street_address, x.unit_num, x.zip_code)
    check(
      !x.address_low_frac &&
        !x.street_postdir &&
        a.street_number ===
          String(x.address_low) +
            clean(x.address_low_suffix) +
            (x.address_high ? '-' + x.address_high : '') &&
        a.street_name === clean(x.street_name) &&
        clean(a.street_pre_directional_text) === clean(x.street_predir) &&
        clean(a.street_suffix_type) === clean(x.street_suffix),
      'Conflicting DOR street',
    )
    if (!address) address = a
    for (const key of Object.keys(a)) {
      // A missing unit cannot be reconciled with a named one. Earlier deeds may omit ZIP+4.
      const postal = key === 'postal_code' || key === 'plus_four_postal_code'
      check(
        a[key] === address[key] || (postal && (a[key] == null || address[key] == null)),
        'Different deed premises',
      )
    }
    check(
      typeof x.document_date === 'string' && /T\d\d:\d\d:\d\dZ$/.test(x.document_date),
      'Missing deed date',
    )
    day(x.document_date.slice(0, 10))
  }
  return { list, address }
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
  transfers(response.json(), id)
  await tools.capture.save('record', response)
}
