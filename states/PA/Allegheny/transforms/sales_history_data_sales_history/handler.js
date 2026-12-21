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

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  let serial = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++serial, from, to })
  async function evidence(key, url, q) {
    const c = captures.find((x) => x.name === key),
      r = c?.request,
      actual = r?.multiValueQueryString
    check(
      r?.method === 'GET' &&
        r.url === url &&
        actual &&
        Object.keys(actual).length === Object.keys(q).length &&
        Object.keys(q).every((k) => JSON.stringify(q[k]) === JSON.stringify(actual[k])) &&
        input.capture_documents[key],
      'Conflicting ' + key + ' evidence',
    )
    const ref = 'source_http_request_' + key
    await writeJson(ref, r)
    await link('source_http_request_has_source_document', ref, input.capture_documents[key])
  }
  async function add(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_parcel')
  }
  async function attach(type, value, key = type) {
    await add(type, value, key)
    await link('property_has_' + (type === 'normalized_address' ? 'address' : type), 'property', key)
  }
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.result?.records?.[0]?.PARID
  const record = parcel(data, id)
  await evidence('parcel', endpoint, parcelQuery(id))

  const r = record[0],
    title = 'sale transactions'
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }

  const site = siteOf(r)
  await add('property', property)
  await attach('normalized_address', site)
  const location = { township: null, range: null, section: null, block: null }
  const lotNumber = /\bLOT (\d+[A-Z]?)\s*=/.exec(property.property_legal_description_text || '')
  if (lotNumber) location.lot = lotNumber[1]
  else {
    const planLot = /\bPLAN #?(\d+) LOT\b/.exec(property.property_legal_description_text || '')
    if (planLot) location.lot = planLot[1]
  }
  await attach('location', location)
  const original_url =
    endpoint +
    '?' +
    Object.entries(parcelQuery(id))
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v))
      .join('&')
  await attach('file', { name: 'Allegheny County ' + title + ' ' + id + '.json', original_url })

  const rows = transfers(record)
  const sql = priceQuery(rows)
  check(captures.length === (sql ? 2 : 1), 'Unexpected or missing evidence')
  let multiplicity = {}
  if (sql) {
    await evidence('allocation', endpoint + '_sql', { sql: [sql] })
    multiplicity = counts(JSON.parse(await readCapture('allocation')), sql)
  }
  for (const [i, t] of rows.entries()) {
    const sale = { ownership_transfer_date: t.date }
    if (multiplicity['n' + i] === 1) sale.purchase_price_amount = t.amount
    const key = 'sales_history_' + (i + 1)
    await add('sales_history', sale, key)
    if (sql && Object.hasOwn(multiplicity, 'n' + i))
      await link('sales_history_has_source_http_request', key, 'source_http_request_allocation')

    // This group has a single primary transfer edge. All rows retain their source links.
    if (!i) await link('property_has_sales_history', 'property', key)
    if (!i) await link('sales_history_has_file', key, 'file')
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
