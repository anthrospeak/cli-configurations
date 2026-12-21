const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const directions = /^(N|E|S|W|NE|SE|SW|NW)$/
const suffixes =
  'St Ave Blvd Rd Dr Ct Pl Pkwy Ln Ter Cir Way Aly Hwy Trl Sq Run Pike Pt Vw Path Walk Hl Rdg Row Park'.split(
    ' ',
  )
const unknown =
  /\b(?:UNKNOWN|UNK|UNDEFINED|NOT ASSIGNED|NOT APPLICABLE|NONAME|NO STREET|NOT KNOWN|NOT PROVIDED|UNDEVELOPED|NO NUMBER|SITUS|UNIDENTIFIED|NULL|NONE|TBD|TEST|PENDING|UNASSIGNED|UNNAMED|UNAVAILABLE|NO NAME|NO ADDRESS|NO SITUS|ADDRESS|UNDETERMINED|NOT AVAILABLE|VARIOUS|MULTIPLE|VACANT|NA|PO BOX|N A)\b/

function site(line, city = null, zip = null) {
  const value = clean(line).toUpperCase()
  const match =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9'. -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      value,
    )
  if (!match || unknown.test(value) || (match[3] && !/[A-Z1-9]/.test(match[3])))
    throw Error('Invalid property address')
  const words = match[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const end = words.pop()
  const suffix =
    { AV: 'Ave', WY: 'Way', LA: 'Ln', HILL: 'Hl', RIDGE: 'Rdg', VIEW: 'Vw' }[end] ||
    suffixes.find((s) => s.toUpperCase() === end)
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !suffix ||
    !words.length ||
    words.some(
      (w) => !/[A-Z]/.test(w) || directions.test(w) || /^(?:APT|UNIT|STE|SUITE|LOT|BLDG)$/.test(w),
    )
  )
    throw Error('Ambiguous street or unit')
  return {
    street_number: match[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Hamilton',
    state_code: 'OH',
    country_code: 'US',
  }
}

const endpoint = 'https://data.cincinnati-oh.gov/resource/uhjb-xac9.json'
function calendar(day) {
  if (
    typeof day !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(day) ||
    !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0, 10) !== day
  )
    throw Error('Invalid permit date')
  return day
}
function datePart(value) {
  if (typeof value !== 'string' || !/T00:00:00\.000$/.test(value))
    throw Error('Invalid permit timestamp')
  return calendar(value.slice(0, -13))
}
function key(row) {
  if (
    typeof row[':id'] !== 'string' ||
    !/^row-[A-Za-z0-9._~-]+$/.test(row[':id']) ||
    typeof row.permitnum !== 'string' ||
    !/^[A-Z0-9-]{5,25}$/.test(row.permitnum)
  )
    throw Error('Missing permit identifier')
  return {
    request_identifier: row[':id'],
    permit_number: row.permitnum,
    issued: datePart(row.issueddate),
  }
}
function where(k) {
  return (
    ":id = '" +
    k.request_identifier +
    "' AND permitnum = '" +
    k.permit_number +
    "' AND issueddate = '" +
    k.issued +
    "T00:00:00.000'"
  )
}
function permit(rows) {
  if (!Array.isArray(rows) || rows.length !== 1) throw Error('Expected one Cincinnati permit row')
  const a = rows[0],
    k = key(a)
  if (
    typeof a.originaladdress1 !== 'string' ||
    a.originalcity !== 'CINCINNATI' ||
    a.originalstate !== 'OH' ||
    a.jurisdiction !== 'CINCINNATI' ||
    (a.originalzip && !/^45\d{3}(?:-\d{4})?$/.test(a.originalzip))
  )
    throw Error('Invalid Cincinnati site')
  if (a.link && !a.link.endsWith('?QSPerm=' + k.permit_number))
    throw Error('Conflicting permit number')
  const address = site(a.originaladdress1, a.originalcity, a.originalzip || null)
  if (a.pin != null && typeof a.pin !== 'string') throw Error('Invalid parcel identifier type')
  const parcel = a.pin?.replace(/^"(\d+)"$/, '$1')
  if (a.pin && (!/^0\d{11}$/.test(parcel) || /^0+$/.test(parcel)))
    throw Error('Invalid parcel number')
  const applied = a.applieddate && datePart(a.applieddate)
  if (applied > k.issued) throw Error('Conflicting permit dates')
  if (a.fee != null && !/^\d+(?:\.\d+)?$/.test(a.fee)) throw Error('Invalid fee')
  return { a, k, address, parcel, applied }
}

async function query(tools, fields, filter, offset) {
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      $select: [fields],
      $where: [filter],
      $limit: ['500'],
      $offset: [String(offset)],
      $order: ['permitnum,:id'],
    },
  })
  if (response.status !== 200) throw Error('Cincinnati HTTP ' + response.status)
  const data = response.json()
  if (!Array.isArray(data)) throw Error('Expected a Cincinnati data array')
  return { response, data }
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || calendar(from) > calendar(to))
    throw Error('Expected issue dates only')
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const filter = "issueddate >= '" + from + "' AND issueddate < '" + end + "'"
  const rows = [],
    seen = new Set()
  for (;;) {
    const { data } = await query(tools, ':id,permitnum,issueddate', filter, rows.length)
    for (const row of data) {
      const k = key(row)
      if (k.issued < from || k.issued > to || seen.has(k.request_identifier))
        throw Error('Unexpected permit list row')
      rows.push(k)
      seen.add(k.request_identifier)
    }
    if (data.length < 500) break
  }
  return { rows, listed_count: rows.length }
}

export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(params || {}).length ||
    Object.keys(input).sort().join() !== 'issued,permit_number,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^row-[A-Za-z0-9._~-]+$/.test(input.request_identifier) ||
    typeof input.permit_number !== 'string' ||
    !/^[A-Z0-9-]{5,25}$/.test(input.permit_number)
  )
    throw Error('Expected unchanged Cincinnati list row')
  calendar(input.issued)
  const { response, data } = await query(tools, '*,:id', where(input), 0)
  const { k } = permit(data)
  if (Object.keys(k).some((n) => k[n] !== input[n])) throw Error('Conflicting permit response')
  await tools.capture.save('permit', response)
}
