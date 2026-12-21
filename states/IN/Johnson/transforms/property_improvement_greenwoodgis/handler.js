const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNK|UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IN (4[67]\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    bad.test(place[1]) ||
    /\b(?:UNK|UNKNOWN|TBD|TBA|UNASSIGNED|NONE|NULL|UNAVAILABLE|NOT ASSIGNED|REDACTED)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (/^(?:APT|STE|UNIT|SUITE|BLDG|FLOOR)$/.test(unit)) throw invalidSourceRecord;
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw invalidSourceRecord;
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
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNK|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO (?:NAME|STREET|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE)|UNAVAILABLE|UNDETERMINED|UNSPECIFIED|NOT FOUND|TBA|NOT APPLICABLE|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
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
    county_name: 'Johnson',
    country_code: 'US',
    route_number: null,
  }
}

// City of Greenwood, Residential Permits. The layer declares UTC and publishes
// separate issue year and month. Permit IDs survive layer object ID changes.
const url =
  'https://greenwoodgis.greenwood.in.gov/arcgis/rest/services/Hosted/Home_Starts_WFL1/FeatureServer/0/query'
const category = "permittype = 'BG-NEWSNGL'"
function day(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    s < '1900-01-01' ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return Date.parse(s)
}
function key(row) {
  if (
    typeof row?.request_identifier !== 'string' ||
    !/^(?:BG)?\d{4}-\d+$/.test(row.request_identifier) ||
    typeof row.permit_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.permit_id)
  )
    throw invalidSourceRecord;
  day(row.issued)
  return (
    category +
    ' AND permitid = ' +
    row.permit_id +
    " AND permitnum = '" +
    row.request_identifier +
    "' AND permitissueddate >= DATE '" +
    row.issued +
    "' AND permitissueddate < DATE '" +
    next(row.issued) +
    "'"
  )
}
function next(s) {
  return new Date(day(s) + 86400000).toISOString().slice(0, 10)
}
function identity(a) {
  if (
    !Number.isSafeInteger(a.permitid) ||
    !Number.isSafeInteger(a.permitissueddate) ||
    a.permittype !== 'BG-NEWSNGL'
  )
    throw Error('Missing new single-family permit')
  const row = {
    request_identifier: a.permitnum,
    permit_id: String(a.permitid),
    issued: new Date(a.permitissueddate).toISOString().slice(0, 10),
  }
  key(row)
  if (a.yearissued !== Number(row.issued.slice(0, 4)) || a.monthissued !== Number(row.issued.slice(5, 7)))
    throw invalidSourceRecord;
  return row
}
function query(fields) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: Object.fromEntries(
      Object.entries({ f: 'json', returnGeometry: 'false', ...fields }).map(([k, v]) => [k, [String(v)]]),
    ),
  }
}
function detail(row) {
  return query({ where: key(row), outFields: '*' })
}
function parse(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes,
    row = identity(a)
  if (
    !Number.isSafeInteger(a.objectid) ||
    a.objectid < 1 ||
    a.unitcount !== 1 ||
    !Number.isFinite(a.permitx) ||
    !Number.isFinite(a.permity) ||
    a.permitx < -9600000 ||
    a.permitx > -9570000 ||
    a.permity < 4800000 ||
    a.permity > 4815000
  )
    throw Error('Ambiguous or nonlocal building permit')
  const parts = clean(a.permitlocation).toUpperCase().split(/, */)
  if (parts.length !== 3 || !parts[1] || !parts[2]) throw Error('Missing permit street, city or ZIP')
  const site = address(parts[0], '', parts[1] + ' IN ' + parts[2])
  const unit = /\b(?:UNIT|APT|SUITE|STE) +([A-Z0-9-]+)\b/.exec(clean(a.permitname).toUpperCase())?.[1]
  if (unit && site.unit_identifier !== unit) throw invalidSourceRecord;
  if (
    (a.permitcreateddate != null &&
      (!Number.isSafeInteger(a.permitcreateddate) || a.permitcreateddate > a.permitissueddate)) ||
    (a.cofoissueddate != null &&
      (!Number.isSafeInteger(a.cofoissueddate) || a.cofoissueddate < a.permitissueddate))
  )
    throw Error('Conflicting permit chronology')
  const status = {
    CLOSED: 'Completed',
    ISSUED: 'Permitted',
    INSPECTION: 'InProgress',
    CANCELLED: 'Cancelled',
  }
  if (!Object.hasOwn(status, a.permitstatus) || (a.permitstatus === 'CLOSED' && a.devstage !== 'Finished'))
    throw Error('Unresolved permit status')
  return { row, site, status: status[a.permitstatus] }
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const { row, site, status } = parse(JSON.parse(readCaptureBytes('permit').toString()))
  const caps = input.captures.captures,
    req = caps[0]?.request,
    q = req?.multiValueQueryString,
    expected = detail(row).multiValueQueryString
  if (
    caps.length !== 1 ||
    caps[0].name !== 'permit' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    req.body != null ||
    !q ||
    Object.keys(q).length !== 4 ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
    row.request_identifier !== input.captures.request_identifier
  )
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  async function entity(name, data) {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await entity('normalized_address', site)
  // Neither creation nor occupancy certification establishes application or completion dates.
  await entity('property_improvement', {
    permit_number: row.request_identifier,
    permit_issue_date: row.issued,
    improvement_type: 'ResidentialConstruction',
    improvement_action: 'New',
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await entity('file', {
    name: 'Greenwood residential permit ' + row.request_identifier,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
