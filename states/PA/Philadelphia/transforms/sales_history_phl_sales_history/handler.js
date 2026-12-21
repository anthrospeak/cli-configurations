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
  const id = data.rows?.[0]?.opa_account_num
  const { address, list } = transfers(data, id)
  const r = list[0]
  check(caps.length === 1, 'Unexpected capture count')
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
  for (const [i, x] of list.entries()) {
    const key = 'sales_history_' + (i + 1),
      doc = 'file_' + (i + 1)
    const sale = { ownership_transfer_date: day(x.document_date.slice(0, 10)) }
    if (x.property_count === 1 && Number.isFinite(x.total_consideration) && x.total_consideration > 0)
      sale.purchase_price_amount = x.total_consideration
    await add('sales_history', sale, key)
    // Sales History permits one primary property edge. Preserve every earlier deed and its file.
    if (i === 0) await link('property_has_sales_history', 'property', key)
    await attach('file', file(query(id), 'Philadelphia DOR ' + String(x.document_id)), doc)
    if (i === 0) await link('sales_history_has_file', key, doc)
  }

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
}




async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('s')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
