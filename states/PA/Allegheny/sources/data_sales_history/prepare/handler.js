const endpoint = 'https://data.wprdc.org/api/3/action/datastore_search'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (x) => clean(x).toUpperCase()
const pin = (id) => typeof id === 'string' && /^\d{4}[A-Z]\d{5}[A-Z0-9]{6}$/.test(id)
const missing =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|VACANT|NOT AVAILABLE|NONE|NULL|N\/A|NO ADDRESS|UNDETERMINED|MISSING|TBA|PENDING|NOT APPLICABLE|NO SITUS|NOT ASSIGNED|NO NAME|WITHHELD|UNAVAILABLE|REDACTED|TBD|NA|NOT PROVIDED|UNDEFINED|UNDEVELOPED)\b/
function check(ok, message) {
  if (!ok) throw Error(message)
}
function date(s) {
  check(
    typeof s === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(s) &&
      s >= '1700-01-01' &&
      s !== '1899-12-30' &&
      s !== '1900-01-01' &&
      s < '2100-01-01' &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    'Invalid date',
  )
  return s
}
function query(filters, limit) {
  return { resource_id: [resource], filters: [JSON.stringify(filters)], limit: [String(limit)] }
}
function select(data, q) {
  const r = data.result,
    f = JSON.parse(q.filters[0])
  check(
    data.success === true &&
      !data.error &&
      r?.resource_id === resource &&
      Array.isArray(r.records) &&
      r.total === r.records.length &&
      r.total <= Number(q.limit[0]) &&
      Object.keys(r.filters).length === Object.keys(f).length &&
      Object.keys(f).every((k) => JSON.stringify(f[k]) === JSON.stringify(r.filters[k])),
    'Wrong resource, query or incomplete response',
  )
  return r.records
}
function address(num, street, unit, city, state, zip, municipality) {
  const words = street.split(' ')
  const pre = words.length >= 3 && /^(N|S|E|W|NE|SE|NW|SW)$/.test(words[0]) ? words.shift() : null
  const end = words.pop()
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      LANE: 'Ln',
      BOULEVARD: 'Blvd',
      COURT: 'Ct',
      TERRACE: 'Ter',
      CIRCLE: 'Cir',
      PLACE: 'Pl',
      TRAIL: 'Trl',
    }[end] ||
    'St Ave Rd Dr Ct Blvd Way Cir Hwy Pl Ln Ter Pkwy Trl Sq Aly Path Run Loop Ext Xing Pt Vw Walk Grv Byp Hts Pass Cv Trce Row Plz Pike Park'
      .split(' ')
      .find((v) => v.toUpperCase() === end)
  const name = words.join(' ')
  check(
    /^[1-9]\d*(?:[A-Z]| 1\/2)?$/.test(num) &&
      suffix &&
      /^[A-Z0-9 '\-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|SUITE|STE|BLDG|AND|BOX|ADDRESS)\b|\b(?:ST|DR|RD|AVE|LN|BLVD) \d+/.test(name) &&
      !missing.test(street),
    'Invalid or ambiguous street',
  )
  check(
    /^[A-Z][A-Z '\-]*$/.test(city) && !missing.test(city) && state === 'PA' && /^1[56]\d{3}$/.test(zip),
    'Invalid property city, state or ZIP',
  )
  check(
    !unit || (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) && !missing.test(unit) && !/^0+$/.test(unit)),
    'Invalid property unit',
  )
  const site = {
    country_code: 'US',
    state_code: state,
    county_name: 'Allegheny',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: num,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    street_suffix_type: suffix,
    unit_identifier: unit || null,
    route_number: null,
  }
  if (municipality && !missing.test(municipality))
    site.municipality_name = municipality.replace(/^\d+(?:TH|ND|ST|RD) WARD - /, '')
  return site
}

const resource = '5bbe6c55-bce6-4edb-9d04-68edeb6bf7b1'
const parcelQuery = (id) => query({ PARID: id }, 1000)
function siteOf(r) {
  const f = upper(r.PROPERTYFRACTION),
    unit = upper(r.PROPERTYUNITNO),
    kind = upper(r.PROPERTYADDRESSUNITDESC)
  const dir = upper(r.PROPERTYADDRESSDIR),
    suffix = upper(r.PROPERTYADDRESSSUF)
  check(
    Object.hasOwn(r, 'PROPERTYUNITNO') &&
      (!f || /^(?:[A-Z]|1\/2)$/.test(f)) &&
      (!kind || (unit && /^(?:APT|UNIT|STE|SUITE|#)$/.test(kind))) &&
      (!dir || /^(N|S|E|W|NE|NW|SE|SW)$/.test(dir)) &&
      suffix,
    'Unresolved sale address',
  )
  const num = clean(r.PROPERTYHOUSENUM) + (f === '1/2' ? ' ' : '') + f
  const street = [dir, upper(r.PROPERTYADDRESSSTREET), suffix].filter(Boolean).join(' ')
  const city = upper(r.PROPERTYCITY),
    state = upper(r.PROPERTYSTATE),
    zip = clean(r.PROPERTYZIP)
  const full = [num, street, kind, unit].filter(Boolean).join(' ') + ', ' + city + ', ' + state + ' ' + zip
  check(upper(r.FULL_ADDRESS) === full, 'Conflicting full address')
  return address(num, street, unit, city, state, zip, upper(r.MUNIDESC))
}
function parcel(data, id) {
  const rows = select(data, parcelQuery(id))
  check(pin(id) && rows.length, 'Missing sale records')
  const site = JSON.stringify(siteOf(rows[0]))
  check(
    rows.every((r) => r.PARID === id && JSON.stringify(siteOf(r)) === site && date(r.SALEDATE)) &&
      new Set(rows.map((r) => r._id)).size === rows.length,
    'Conflicting sale parcels, locations or rows',
  )
  return rows.sort(
    (a, b) =>
      b.SALEDATE.localeCompare(a.SALEDATE) ||
      clean(b.RECORDDATE).localeCompare(clean(a.RECORDDATE)) ||
      b._id - a._id,
  )
}
function transfers(rows) {
  return rows.map((r) => ({ date: date(r.SALEDATE), raw: r.SALEDATE, amount: r.PRICE, record: r }))
}
function predicate(t) {
  return '("SALEDATE"=\'' + t.raw + '\' AND "PRICE"=' + t.amount + ')'
}

// Count parcels in the same publisher table only. Do not bring in other parcels' attributes.
function priceQuery(rows) {
  const cols = []
  for (const [i, t] of rows.entries()) {
    const r = t.record
    check(
      t.amount == null || (Number.isFinite(t.amount) && t.amount >= 0 && t.amount <= Number.MAX_SAFE_INTEGER),
      'Invalid consideration',
    )
    if (
      !t.amount ||
      (r && (upper(r.SALECODE) === 'H' || /MULT(?:I|IPLE)|MORE THAN ONE|GROUP OF/.test(upper(r.SALEDESC))))
    )
      continue
    let test = predicate(t)
    if (
      r &&
      /^\d+$/.test(r.DEEDBOOK) &&
      /^\d+$/.test(r.DEEDPAGE) &&
      Number(r.DEEDBOOK) > 0 &&
      Number(r.DEEDPAGE) > 0
    )
      test += ' OR ("DEEDBOOK"=\'' + r.DEEDBOOK + '\' AND "DEEDPAGE"=\'' + r.DEEDPAGE + "')"
    cols.push('count(DISTINCT CASE WHEN ' + test + ' THEN "PARID" END) AS n' + i)
  }
  return cols.length ? 'SELECT ' + cols.join(',') + ' FROM "' + resource + '"' : null
}
function counts(data, sql) {
  const r = data.result
  check(
    data.success === true && !data.error && r?.sql === sql && r.records?.length === 1 && !r.records_truncated,
    'Invalid allocation evidence',
  )
  const keys = sql.match(/n\d+(?=,| FROM)/g),
    row = r.records[0]
  check(
    keys.length === Object.keys(row).length && keys.every((k) => Number.isSafeInteger(row[k]) && row[k] > 0),
    'Missing transfer count',
  )
  return row
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  check(
    pin(id) && Object.keys(input).join() === 'parcel_id' && !Object.keys(params ?? {}).length,
    'Only parcel_id as a 16-character string is accepted',
  )
  const reply = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: parcelQuery(id),
  })
  check(reply.status === 200, 'Parcel HTTP ' + reply.status)
  const record = parcel(reply.json(), id)
  await tools.capture.save('parcel', reply)

  const sql = priceQuery(transfers(record))
  if (sql) {
    const response = await tools.http.request({
      method: 'GET',
      url: endpoint + '_sql',
      multiValueQueryString: { sql: [sql] },
    })
    check(response.status === 200, 'Sale allocation HTTP ' + response.status)
    counts(response.json(), sql)
    await tools.capture.save('allocation', response)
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
