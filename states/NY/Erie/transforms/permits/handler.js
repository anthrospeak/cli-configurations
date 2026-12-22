// City of Buffalo issued permit
const url = 'https://data.buffalony.gov/resource/9p2d-f3yt.json'
const fields = 'apno,issued,aptype,fees,stname,city,state,zip,sbl'
const valid = (id) => typeof id === 'string' && /^[A-Z0-9][A-Z0-9-]{1,49}$/.test(id)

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

function query(id, issued) {
  return { $select: [fields], apno: [id], issued: [issued], $limit: ['2'] }
}
function exact(data, id, issued) {
  const rows = data
  return (
    valid(id) &&
    Array.isArray(rows) &&
    rows.length <= 1 &&
    rows.every(
      (a) =>
        a &&
        Object.keys(a).every((k) => fields.split(',').includes(k)) &&
        a.apno === id &&
        a.issued === issued &&
        timestamp(issued),
    )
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
  const id = q?.apno?.[0],
    issued = q?.issued?.[0]
  if (!timestamp(issued)) return reject('INVALID_ISSUE_DATE')
  if (
    !valid(id) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id) ||
    !matches(c.request, query(id, issued), archive.sourceUrl) ||
    !exact(data, id, issued)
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
    name: 'City of Buffalo issued permit ' + id,
    original_url: archive.sourceUrl,
  })
  await emit('normalized_address', result.site, {
    street_number: 'stname',
    street_name: 'stname',
    street_suffix_type: 'stname',
    municipality_name: 'city',
    postal_code: 'zip',
    state_code: 'state',
  })
  await publish(result, emit, link)
}
function verify(data, id) {
  const a = data[0]
  if (
    a.state !== 'NY' ||
    clean(a.city) !== 'BUFFALO' ||
    !clean(a.aptype) ||
    a.issued.slice(0, 10) > new Date().toISOString().slice(0, 10)
  )
    return
  const parts = /^(\d+[A-Z]?) (.+)$/.exec(clean(a.stname))
  const site = parts && address(parts[1], parts[2], a.city, a.zip)
  if (!site || typeof a.sbl !== 'string' || !/^\d{16}(?:\d{4})?$/.test(a.sbl) || /^0+$/.test(a.sbl))
    return
  const type = {
    ELECTRICAL: 'Electrical',
    PLUMBING: 'Plumbing',
    HEATING: 'MechanicalHVAC',
    DEMOLITION: 'Demolition',
    ROOFING: 'Roofing',
    SOLAR: 'Solar',
  }[a.aptype]
  const improvement = {
    permit_number: id,
    permit_issue_date: a.issued.slice(0, 10),
    improvement_type: typeof type === 'string' ? type : null,
    improvement_action: a.aptype === 'REPAIR' ? 'Repair' : null,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  // The city reports the fee separately from a potentially shared project value.
  if (a.fees != null) {
    if (typeof a.fees !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/.test(a.fees)) return
    improvement.fee = Number(a.fees)
  }
  return { site, improvement, parcel: { parcel_identifier: a.sbl } }
}
async function publish({ improvement, parcel }, emit, link) {
  await emit('parcel', parcel, { parcel_identifier: 'sbl' })
  await emit('property_improvement', improvement, {
    permit_number: 'apno',
    permit_issue_date: 'issued',
    improvement_status: 'issued',
    improvement_type: 'aptype',
    improvement_action: 'aptype',
    fee: 'fees',
  })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
}
