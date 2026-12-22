// City of Buffalo valuation sales
const url = 'https://data.buffalony.gov/resource/tndx-c4xz.json'
const fields = 'print_key,st_no,st_name,sale_date,sale_price,class_code'
const valid = (id) =>
  typeof id === 'string' && /^\d{1,3}(?:\.\d*)?-\d+(?:\.\d+)?-\d+(?:\.\d+)?$/.test(id)

function query(id) {
  return { $select: [fields], print_key: [id], $order: ['sale_date DESC'], $limit: ['2'] }
}
function exact(data, id) {
  const rows = data
  return (
    valid(id) &&
    Array.isArray(rows) &&
    rows.length <= 1 &&
    rows.every(
      (a) => a && Object.keys(a).every((k) => fields.split(',').includes(k)) && a.print_key === id,
    )
  )
}

function day(value) {
  return (
    typeof value === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  )
}
function timestamp(value) {
  return (
    typeof value === 'string' &&
    day(value.slice(0, 10)) &&
    /^T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}$/.test(value.slice(10))
  )
}
const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function address(number, street, town = null, zip = null, unit = null) {
  const n = clean(number),
    line = clean(street),
    muni = clean(town),
    postal = clean(zip),
    apt = clean(unit)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(n) ||
    !/^[-A-Z0-9 ']+$/.test(line) ||
    !/[A-Z]/.test(line) ||
    /^(?:\d+ |P O BOX )/.test(line) ||
    /\b(?:UNKNOWN|UNNAMED|NONE|VACANT|NULL|TBD|UNIT|APT|STE|SUITE|BLDG|FLOOR|PO BOX|UNASSIGNED|NO ADDRESS|NOT ASSIGNED)\b/.test(
      line + ' ' + muni,
    )
  )
    return null
  if (town !== null && !/^[A-Z][A-Z '-]*$/.test(muni)) return null
  if (zip != null && (typeof zip !== 'string' || (postal && !/^14\d{3}(-\d{4})?$/.test(postal))))
    return null
  if (
    unit != null &&
    (typeof unit !== 'string' || (apt && !/^(?!0+$)[A-Z0-9][A-Z0-9-]*$/.test(apt)))
  )
    return null
  // Some Buffalo feeds give only the street name. Never supply a missing suffix.
  const parts = line.split(' '),
    dir = (s) => /^(?:N|S|E|W|NW|NE|SW|SE)$/.test(s)
  const post = parts.length > 1 && dir(parts.at(-1)) ? parts.pop() : null
  const aliases = {
    AVENUE: 'Ave',
    STREET: 'St',
    ROAD: 'Rd',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    COURT: 'Ct',
    PLACE: 'Pl',
    PARKWAY: 'Pkwy',
    TERRACE: 'Ter',
  }
  const suffix =
    parts.length > 1
      ? aliases[parts.at(-1)] ||
        'St Ave Rd Ln Ct Dr Blvd Pl Pkwy Ter Way Cir Trl Path Plz Sq Hwy Walk Tpke Cv Cres'
          .split(' ')
          .find((x) => x.toUpperCase() === parts.at(-1))
      : null
  if (suffix) parts.pop()
  const pre = parts.length > 1 && dir(parts[0]) ? parts.shift() : null
  if (parts.some(dir) || !/[A-Z]/.test(parts.join(' '))) return null
  return {
    street_number: n,
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: apt || null,
    municipality_name: muni || null,
    city_name: null,
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.slice(6) || null,
    county_name: 'Erie',
    state_code: 'NY',
    country_code: 'US',
  }
}

function matches(req, expected, sourceUrl) {
  if (req?.url !== url || req.method !== 'GET' || Object.keys(req).length !== 3) return false
  const q = req.multiValueQueryString
  if (
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    !Object.entries(expected).every(
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    )
  )
    return false
  const encode = (s) => encodeURIComponent(s).replace(/'/g, '%27').replace(/%20/g, '+')
  return (
    sourceUrl ===
    url +
      '?' +
      Object.entries(q)
        .map(([k, [v]]) => encode(k) + '=' + encode(v))
        .join('&')
  )
}

export async function handler(ctx) {
  const { input, block, reject, skip, retry, readCapture, writeJson, writeRelationship, map } = ctx
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_ARCHIVE')
  const c = archive.captures[0]
  if (archive.captures.length !== 1 || c?.name !== 'record' || c.type !== 'json' || !c.request)
    return reject('INVALID_CAPTURE_SET')
  if (!input.capture_documents?.record) return block('EMBED_CAPTURES_REQUIRED')
  const raw = await readCapture('record')
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return reject('INVALID_JSON')
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return retry('TEMPORARY_SOURCE_ERROR')
  const q = c.request.multiValueQueryString
  const id = q?.print_key?.[0]
  if (
    !valid(id) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id) ||
    !matches(c.request, query(id), archive.sourceUrl) ||
    !exact(data, id)
  )
    return reject('EVIDENCE_CONFLICT')
  if (!data.length) return skip('NO_SOURCE_RECORD')
  const result = verify(data, id)
  if (!result) return reject('INVALID_RECORD')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, obj, trace = {}, name = type, index = 0) {
    for (const [field, attr] of Object.entries(trace))
      if (obj[field] != null) map('record', [index, attr], { entity: name, field })
    await writeJson(name, obj)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.record,
  )
  await emit('file', {
    name: 'City of Buffalo valuation sales ' + id,
    original_url: archive.sourceUrl,
  })
  await emit('normalized_address', result.site, {
    street_number: 'st_no',
    street_name: 'st_name',
    street_suffix_type: 'st_name',
  })
  await publish(result, emit, link)
}
function property(id, code) {
  const result = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const usage = {
    1: 'Agricultural',
    2: 'Residential',
    4: 'Commercial',
    5: 'Recreational',
    7: 'Industrial',
  }[code?.[0]]
  if (usage) result.property_usage_type = usage
  return result
}
function location(key) {
  const parts =
    typeof key === 'string' && /^\d{1,3}(?:\.\d*)?-(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(key)
  if (!parts) return null
  return { section: null, township: null, range: null, block: parts[1], lot: parts[2] }
}
async function base({ prop, loc }, emit, link) {
  await emit('property', prop, {
    parcel_identifier: 'print_key',
    property_usage_type: 'class_code',
  })
  await emit('location', loc, { block: 'print_key', lot: 'print_key' })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_file', 'property', 'file')
  await link('property_has_location', 'property', 'location')
}
// Buffalo Assessment & Taxation excludes multi-parcel transactions from
// tndx-c4xz. The publisher keys this valuation subset by print key, not event.
function verify(data, id) {
  const a = data[0],
    site = address(a.st_no, a.st_name),
    loc = location(id)
  if (
    !site ||
    !loc ||
    !timestamp(a.sale_date) ||
    a.sale_date.slice(0, 10) > new Date().toISOString().slice(0, 10)
  )
    return
  const sale = { ownership_transfer_date: a.sale_date.slice(0, 10) }
  if (a.sale_price != null) {
    if (
      typeof a.sale_price !== 'string' ||
      !/^\d{1,12}(?:\.\d{1,2})?$/.test(a.sale_price) ||
      Number(a.sale_price) <= 0
    )
      return
    sale.purchase_price_amount = Number(a.sale_price)
  }
  return { prop: property(id, a.class_code), loc, site, sale }
}
async function publish(result, emit, link) {
  await base(result, emit, link)
  await emit('sales_history', result.sale, {
    ownership_transfer_date: 'sale_date',
    purchase_price_amount: 'sale_price',
  })
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_file', 'sales_history', 'file')
}
