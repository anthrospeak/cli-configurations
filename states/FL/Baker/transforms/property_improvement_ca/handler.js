const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(
        / (STREET|ROAD|LANE|CIRCLE|DRIVE|AVENUE|COURT|TRAIL|BOULEVARD)(?= |$)/g,
        (_, word) =>
          ' ' +
          {
            STREET: 'ST',
            ROAD: 'RD',
            LANE: 'LN',
            CIRCLE: 'CIR',
            DRIVE: 'DR',
            AVENUE: 'AVE',
            COURT: 'CT',
            TRAIL: 'TRL',
            BOULEVARD: 'BLVD',
          }[word],
      )
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|ADDRESS|NONAME|MISSING|TEST|UNDEFINED|NOT APPLICABLE|NO NUMBER|UNIDENTIFIED|TBA|NO CITY|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|X+)$/.test(m[6] || unit || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL|CIR|TRL) \d/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    (postal !== null && !/^3[2-4]\d{3}$/.test(clean(postal))) ||
    (clean(extra) && !unit) ||
    (m[6] && unit && m[6] !== unit)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal) || null,
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}
const layer = 'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/ERP/MapServer/1/query'
const places = {
  MACCLENNY: '32063',
  SANDERSON: '32087',
  'GLEN ST MARY': '32040',
  'GLEN ST. MARY': '32040',
  'GLEN SAINT MARY': '32040',
  OLUSTEE: '32072',
}
const day = (ms) => {
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2007, 0, 1))
    throw invalidSourceRecord;
  return new Date(ms).toISOString().slice(0, 10)
}
function valid(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    day(Date.parse(s)) === s
  )
}
// Layer 1 is DEP's issued permit layer. Effective dates for general permits
// are agency actions. They are not independently labeled issuance days.
function range(from, to) {
  if (!valid(from) || !valid(to) || from > to) throw Error('Expected inclusive agency action dates')
  const area = Object.entries(places)
    .map(([city, zip]) => "(CITY='" + city + "' AND ZIP5='" + zip + "')")
    .join(' OR ')
  return (
    "DISTRICT='NED' AND STATE='FL' AND PERMIT_STATUS='Issued' AND AGENCY_ACTION IN ('Issued','Effective') AND (" +
    area +
    ") AND AGENCY_ACTION_DATE >= DATE '" +
    from +
    "' AND AGENCY_ACTION_DATE < DATE '" +
    day(Date.parse(to) + 86400000) +
    "'"
  )
}
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'action_date,object_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^\d{7}-\d{3}-[A-Z]{2}$/.test(row.permit_number)
  )
    throw invalidSourceRecord;
  return (
    'OBJECTID=' +
    row.object_id +
    " AND PERMIT_ID='" +
    row.permit_number +
    "' AND " +
    range(row.action_date, row.action_date)
  )
}
const query = (where) => ({
  where: [where],
  outFields: ['*'],
  returnGeometry: ['false'],
  orderByFields: ['OBJECTID ASC'],
  f: ['json'],
})
function records(body) {
  if (body.error || body.exceededTransferLimit || !Array.isArray(body.features))
    throw invalidSourceRecord;
  return body.features.map((f) => f.attributes)
}
function key(r) {
  if (
    !Number.isSafeInteger(r.OBJECTID) ||
    r.PERMIT_STATUS !== 'Issued' ||
    !['Issued', 'Effective'].includes(r.AGENCY_ACTION) ||
    r.STATE !== 'FL' ||
    r.DISTRICT !== 'NED' ||
    !Object.hasOwn(places, r.CITY) ||
    places[r.CITY] !== r.ZIP5 ||
    r.PERMITTING_PROGRAM !== 'ENVIRONMENTAL RESOURCE PERMITTING' ||
    !/^\d+$/.test(r.LOCATION_ID) ||
    r.PERMIT_ID.split('-')[0] !== r.LOCATION_ID.padStart(7, '0') ||
    (r.DOCUMENTS &&
      r.DOCUMENTS !==
        'https://prodenv.dep.state.fl.us/DepNexus/public/facilitysearch?pagination=true&facility.id=ERP_' +
          r.LOCATION_ID)
  )
    throw invalidSourceRecord;
  const row = {
    object_id: String(r.OBJECTID),
    permit_number: r.PERMIT_ID,
    action_date: day(r.AGENCY_ACTION_DATE),
  }
  selector(row)
  return row
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const items = records(JSON.parse(await readCapture('permit')))
  const { captures, sourceUrl, request_identifier } = input.captures,
    c = captures[0],
    request = c?.request
  if (
    items.length !== 1 ||
    captures.length !== 1 ||
    c.name !== 'permit' ||
    c.type !== 'json' ||
    c.path !== 'captures/permit.json' ||
    request_identifier != null ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url'
  )
    throw invalidSourceRecord;
  const r = items[0],
    row = key(r),
    where = selector(row),
    q = query(where)
  const encode = (s) =>
    encodeURIComponent(s)
      .replaceAll("'", '%27')
      .replaceAll('%20', '+')
      .replaceAll('(', '%28')
      .replaceAll(')', '%29')
  if (
    JSON.stringify(request.multiValueQueryString) !== JSON.stringify(q) ||
    sourceUrl !==
      layer +
        '?' +
        Object.entries(q)
          .map(([k, v]) => k + '=' + encode(v[0]))
          .join('&')
  )
    throw Error('DEP selector conflict')
  const line = upper(r.STREET_ADDRESS).replace(/ (COUNTY|STATE) ROAD (\d+[A-Z]?)$/, ' $1 RD $2')
  const site = { ...address(line, '', r.CITY.replace('.', ''), r.ZIP5), county_name: 'Baker' }
  if (r.ZIP4 != null) {
    if (!/^\d{4}$/.test(r.ZIP4)) throw Error('Invalid ZIP extension')
    site.plus_four_postal_code = r.ZIP4
  }
  const desc = upper(r.PROJECT_NAME)
  for (const match of (desc + ' ' + upper(r.LOCATION_NAME)).matchAll(
    /\b(?:UNIT|SUITE|APT|STE) #?([A-Z0-9-]+)\b/g,
  )) {
    if (match[1] !== site.unit_identifier) throw invalidSourceRecord;
  }
  const other = clean(r.LOCATION_NAME).split('/').pop().trim()
  if (/^\d+ /.test(other) && upper(other) !== upper(r.STREET_ADDRESS))
    throw Error('Ambiguous DEP location')
  if (r.RECEIVED_DATE != null && r.RECEIVED_DATE > r.AGENCY_ACTION_DATE)
    throw Error('Reversed permit dates')
  const item = {
    permit_number: row.permit_number,
    improvement_status: 'Permitted',
    improvement_type: /\b(?:BULKHEAD|RAMP|DOCK|PIER|SEAWALL)\b/.test(desc)
      ? 'DockAndShore'
      : /\bFENC(?:E|ING)\b/.test(desc)
        ? 'Fencing'
        : /\b(?:STORAGE|PARKING|SITE|STORMWATER|FILL)\b/.test(desc)
          ? 'SiteDevelopment'
          : null,
    improvement_action: /\bREPLACE(?:MENT)?\b/.test(desc)
      ? 'Replacement'
      : /\bREPAIR\b/.test(desc)
        ? 'Repair'
        : undefined,
    application_received_date: r.RECEIVED_DATE == null ? null : day(r.RECEIVED_DATE),
    permit_issue_date: r.AGENCY_ACTION === 'Issued' ? row.action_date : null,
    completion_date: null,
    contractor_type: null,
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('property_improvement', item)
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', {
    name: ['Florida DEP', r.PERMIT_TYPE, r.PERMIT_ID, desc, r.AGENCY_ACTION, row.action_date].join(
      ' - ',
    ),
    original_url: r.DOCUMENTS || sourceUrl.replaceAll('*', '%2A'),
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
