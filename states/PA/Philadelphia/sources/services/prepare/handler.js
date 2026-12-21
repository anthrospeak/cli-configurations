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

const url =
  'https://services.arcgis.com/fLeGjb7u4uXqeF9q/arcgis/rest/services/PWD_PARCELS/FeatureServer/0/query'
const query = (id) => ({
  where: ["brt_id='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function parcel(data, id) {
  check(
    account(id) && !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Missing or ambiguous PWD parcel',
  )
  const f = data.features[0],
    r = f.attributes
  check(
    r.brt_id === id && r.num_brt === 1 && r.num_accounts === 1 && String(r.parcelid) === r.parcel_id,
    'Wrong or shared PWD parcel',
  )
  const address = site(r.address)
  const rings = f.geometry?.rings
  check(
    data.spatialReference?.wkid === 4326 &&
      rings?.length === 1 &&
      rings[0].length >= 4 &&
      JSON.stringify(rings[0][0]) === JSON.stringify(rings[0].at(-1)),
    'Missing or non-simple PWD geometry',
  )
  const polygon = rings[0].map(([longitude, latitude]) => {
    check(
      longitude > -75.4 && longitude < -74.9 && latitude > 39.8 && latitude < 40.2,
      'Invalid Philadelphia boundary',
    )
    return { longitude, latitude }
  })
  return { address, r, polygon }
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
  parcel(response.json(), id)
  await tools.capture.save('record', response)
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
