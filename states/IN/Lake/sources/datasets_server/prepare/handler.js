const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNK|UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  cityZip = cityZip.replace(/\./g, '')
  const place = /^([A-Z][A-Z '-]*) IN (46[34]\d{2})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    bad.test(place[1]) ||
    /\b(?:UNK|UNKNOWN|TBD|TBA|UNASSIGNED|NONE|NULL|UNAVAILABLE|NOT ASSIGNED|REDACTED)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw Error('Missing Lake property address')
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (/^(?:APT|STE|UNIT|SUITE|BLDG|FLOOR)$/.test(unit)) throw Error('Missing unit number')
  if (unit.includes(' ') && !/^(?:APT|STE|UNIT|SUITE|#) [A-Z0-9-]+$/.test(unit)) throw Error('Ambiguous unit')
  if (inline && unit && unit !== inline) throw Error('Conflicting unit')
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))) throw Error('Invalid unit')
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|WITHHELD|TEMPORARY|VARIOUS|MULTIPLE|TEST|PLACEHOLDER|INVALID|PENDING|UNK|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO (?:NAME|STREET|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE)|UNAVAILABLE|UNDETERMINED|UNSPECIFIED|NOT FOUND|TBA|NOT APPLICABLE|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw Error('Ambiguous or placeholder situs')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Lake',
    country_code: 'US',
    route_number: null,
  }
}
// RealEstateDataset.com U.S. Property Records, 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/ — normalized linked records.
// The public mirror indexes a subset. It supplies at most one lagged last sale.
const url = 'https://datasets-server.huggingface.co/filter'
const dataset = 'realestatedataset/us-property-records'
const parcel = (id) => {
  if (typeof id !== 'string' || !/^45(?!0{16}$)\d{16}$/.test(id))
    throw Error('Expected a compact 18-digit Lake state PIN')
  return `"parcel_apn"='${id}'`
}
const query = (clause, n) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: [`"county_fips"='18089' AND ${clause}`],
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
    a?.county_fips !== '18089' ||
    a.state !== 'IN' ||
    a.parcel_apn !== id ||
    typeof a.id !== 'string' ||
    !/^stp_[A-Za-z0-9]+$/.test(a.id) ||
    !Object.hasOwn(a, 'unit') ||
    (a.unit !== null && typeof a.unit !== 'string') ||
    typeof a.city !== 'string' ||
    typeof a.street !== 'string' ||
    typeof a.zip !== 'string' ||
    !/^46[34]\d{2}$/.test(a.zip) ||
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    a.lat < 41.14 ||
    a.lat > 41.78 ||
    a.lng < -87.57 ||
    a.lng > -87.18
  )
    throw Error('Ambiguous or conflicting Lake snapshot')
  if (a.property_type === 'condo' && !clean(a.unit) && !/(?:#|UNIT |APT )\w+/i.test(a.street))
    throw Error('Missing condominium unit')
  const site = address(
    clean(a.street).toUpperCase(),
    clean(a.unit).toUpperCase(),
    clean(a.city).toUpperCase() + ' ' + a.state + ' ' + a.zip,
  )
  // The 2026-12 public release ends at the publisher’s 180-day cutoff.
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
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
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
