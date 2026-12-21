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

const url =
  'https://services.arcgis.com/fLeGjb7u4uXqeF9q/arcgis/rest/services/OPA_PROPERTIES_PUBLIC/FeatureServer/0/query'
const query = (id) => ({
  where: ["parcel_number='" + id + "'"],
  outFields: ['*'],
  outSR: ['4326'],
  f: ['json'],
})
function parcel(data, id) {
  check(
    account(id) && !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Missing or ambiguous OPA property',
  )
  const f = data.features[0],
    r = f.attributes
  check(
    r.parcel_number === id && Number.isSafeInteger(r.sale_date) && r.sale_date !== 0,
    'Missing sale date or wrong OPA account',
  )
  const date = day(new Date(r.sale_date).toISOString().slice(0, 10))
  const address = opaSite(r)
  check(!f.geometry || data.spatialReference?.wkid === 4326, 'Unexpected coordinate system')
  return { address, date, r: { ...r, lat: f.geometry?.y, lng: f.geometry?.x } }
}
// Check whether the same instrument is reported on other OPA accounts, without fetching their records.
function allocation(r) {
  if (!/^(?!0+$)\d{7,8}$/.test(r.book_and_page) || !Number.isFinite(r.sale_price) || r.sale_price <= 0)
    return null
  return { where: ["book_and_page='" + r.book_and_page + "'"], returnCountOnly: ['true'], f: ['json'] }
}
function count(data) {
  check(
    !data.error && !data.exceededTransferLimit && Number.isSafeInteger(data.count) && data.count >= 1,
    'Missing instrument count',
  )
  return data.count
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

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const response = await request(tools, query(id))
  const { r } = parcel(response.json(), id)
  await tools.capture.save('record', response)
  const q = allocation(r)
  if (q) {
    const other = await request(tools, q)
    count(other.json())
    await tools.capture.save('allocation', other)
  }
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
