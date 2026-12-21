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

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function evidence(name, q) {
    const matches = caps.filter((c) => c.name === name)
    const req = matches[0]?.request
    const actual = req?.multiValueQueryString
    check(
      matches.length === 1 &&
        req.method === 'GET' &&
        req.url === url &&
        actual &&
        Object.keys(q).length === Object.keys(actual).length &&
        Object.keys(q).every((k) => JSON.stringify(actual[k]) === JSON.stringify(q[k])) &&
        input.capture_documents[name],
      'Capture does not match ' + name + ' query',
    )
    const ref = 'source_http_request_' + name
    await writeJson(ref, req)
    await link('source_http_request_has_source_document', ref, input.capture_documents[name])
  }
  async function add(type, value, key = type, source = 'record') {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  }

  function file(q, name) {
    return {
      name: name + '.json',
      original_url:
        url +
        '?' +
        Object.entries(q)
          .map(
            ([k, [v]]) =>
              k + '=' + encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
          )
          .join('&'),
    }
  }

  const data = JSON.parse(await readCapture('record'))
  const id = data.features?.[0]?.attributes?.parcel_number
  const { address, r, date } = parcel(data, id)
  check(caps.length === (allocation(r) ? 2 : 1), 'Unexpected capture count')
  await evidence('record', query(id))
  async function attach(type, value, key = type, source = 'record') {
    await add(type, value, key, source)
    await link('property_has_' + (type === 'normalized_address' ? 'address' : type), 'property', key)
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }

  await add('property', property)
  await attach('normalized_address', address)
  const location = { township: null, range: null, section: null, block: null }
  if (r.lat != null || r.lng != null) {
    check(
      Number.isFinite(r.lat) &&
        Number.isFinite(r.lng) &&
        r.lat > 39.8 &&
        r.lat < 40.2 &&
        r.lng > -75.4 &&
        r.lng < -74.9,
      'Invalid Philadelphia point',
    )
    location.latitude = r.lat
    location.longitude = r.lng
  }
  await attach('location', location)

  await attach('file', file(query(id), 'OPA transfer ' + id))
  const sale = { ownership_transfer_date: date }
  const q = allocation(r)
  if (q) {
    await evidence('allocation', q)
    if (count(JSON.parse(await readCapture('allocation'))) === 1) sale.purchase_price_amount = r.sale_price
  }
  await attach('sales_history', sale)
  if (q)
    await link('sales_history_has_source_http_request', 'sales_history', 'source_http_request_allocation')
  await link('sales_history_has_file', 'sales_history', 'file')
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
