const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:NOT AVAILABLE|NO SITUS|UNDETERMINED|UNDEFINED|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO STREET|NO NAME|N\/?A|NOT APPLICABLE|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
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
    ...(county ? { county_name: 'Jefferson' } : {}),
    country_code: 'US',
  }
}

// RealEstateDataset.com U.S. Property Records, 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/ — normalized linked records.
// The public mirror indexes a subset. It supplies at most one lagged last sale.
const url = 'https://datasets-server.huggingface.co/filter'
const dataset = 'realestatedataset/us-property-records'
const parcel = (id) => {
  if (typeof id !== 'string' || !/^\d{10}$/.test(id) || /^0+$/.test(id))
    throw Error('Expected digits of the Jefferson assessment number')
  return '"parcel_apn"=' + String.fromCharCode(39) + id + "'"
}
const query = (clause, n) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: [`"county_fips"='22051' AND ${clause}`],
  length: [String(n)],
})
const sameSale = (a) =>
  query(`"last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`, 0)
function valid(data) {
  if (
    data.error ||
    !Array.isArray(data.rows) ||
    !Number.isSafeInteger(data.num_rows_total) ||
    data.num_rows_total < 1 ||
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train')
  )
    throw Error('Missing or inconsistent dataset result')
}
function count(data) {
  valid(data)
  if (data.rows.length) throw Error('Expected count only')
  return data.num_rows_total
}
function select(data, id) {
  valid(data)
  const result = data.rows[0],
    a = result?.row
  if (
    data.num_rows_total !== 1 ||
    data.rows.length !== 1 ||
    result.truncated_cells?.length !== 0 ||
    a?.county_fips !== '22051' ||
    a.state !== 'LA' ||
    a.parcel_apn !== id ||
    !/^stp_[A-Za-z0-9]+$/.test(a.id) ||
    !Object.hasOwn(a, 'unit') ||
    (a.unit !== null && typeof a.unit !== 'string') ||
    typeof a.city !== 'string' ||
    typeof a.street !== 'string' ||
    typeof a.zip !== 'string' ||
    !/^700(?:0[1-6]|3[67]|5[368]|6[25]|67|72|94)$/.test(a.zip) ||
    ![
      'METAIRIE',
      'BRIDGE CITY',
      'WESTWEGO',
      'WAGGAMAN',
      'AVONDALE',
      'MARRERO',
      'KENNER',
      'HARAHAN',
      'GRETNA',
      'RIVER RIDGE',
      'HARVEY',
      'TERRYTOWN',
      'GRAND ISLE',
      'JEFFERSON',
      'ELMWOOD',
      'LAFITTE',
      'JEAN LAFITTE',
      'BARATARIA',
      'CROWN POINT',
      'TIMBERLANE',
    ].includes(clean(a.city)) ||
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    a.lat < 29.15 ||
    a.lat > 30.12 ||
    a.lng < -90.48 ||
    a.lng > -89.84
  )
    throw Error('Ambiguous or conflicting Jefferson snapshot')
  parcel(id)
  const site = address(a.street, clean(a.city), a.zip, a.unit, true, true)
  if (a.property_type === 'condo' && !site.unit_identifier) throw Error('Missing condo unit')
  const d = a.last_sold_date,
    p = a.last_sold_price
  if (d === null && p === null) {
    return { a, site }
  }
  if (
    typeof d !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
    d < '1800-01-01' ||
    d > '2026-06-03' ||
    ['1900-01-01', '1899-12-30'].includes(d) ||
    new Date(d).toISOString().slice(0, 10) !== d ||
    (p !== null && (!Number.isSafeInteger(p) || p < 1000))
  )
    throw Error('Invalid last sale')
  return { a, site }
}
async function acquireParcel({ input, params, tools }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Only parcel_id is supported')
  async function get(multiValueQueryString) {
    const request = { url, method: 'GET', multiValueQueryString }
    let r = await tools.http.request(request)
    for (let n = 0; n < 2 && r.status === 503 && r.json().error?.includes('index is loading'); n++)
      r = await tools.http.request(request)
    if (r.status !== 200) throw Error('Dataset HTTP ' + r.status)
    return r
  }
  const r = await get(query(parcel(input.parcel_id), 2))
  const { a } = select(r.json(), input.parcel_id)
  await tools.capture.save('record', r)
  if (a.last_sold_price !== null) {
    const result = await get(sameSale(a))
    count(result.json())
    await tools.capture.save('count', result)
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
