const layer =
  'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/COASTAL_ENV_PERM/MapServer/1/query'
const isDay = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0) throw Error('Invalid permit date')
  return new Date(ms).toISOString().slice(0, 10)
}
function issueRange(date) {
  if (!isDay(date)) throw invalidSourceRecord;
  return (
    "PERMIT_NUM LIKE 'WL%' AND STATUS='Issued' AND ISSUE_DATE >= DATE '" +
    date +
    "' AND ISSUE_DATE < DATE '" +
    day(Date.parse(date) + 86400000) +
    "'"
  )
}
function selector(row) {
  if (
    !row ||
    Array.isArray(row) ||
    Object.keys(row).length !== 3 ||
    Object.keys(row).sort().join() !== 'issued,object_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^WL\d{6}(?: [A-Z0-9-]+)*$/.test(row.permit_number)
  )
    throw invalidSourceRecord;
  return (
    'OBJECTID=' +
    row.object_id +
    " AND PERMIT_NUM='" +
    row.permit_number +
    "' AND " +
    issueRange(row.issued)
  )
}
function key(r) {
  if (!Number.isSafeInteger(r.OBJECTID)) throw Error('Missing object ID')
  if (
    r.STATUS !== 'Issued' ||
    !/^WL-/.test(r.FIRST_MONUMENT_DIRDIST) ||
    !/^https:\/\/prodapps\.dep\.state\.fl\.us\/bcms\/secure\/PermitDetails\/getPermit\/\d+$/.test(
      r.SUMMARY_REPORT,
    )
  )
    throw Error('Wrong county, status or permit reference')
  const row = {
    object_id: String(r.OBJECTID),
    permit_number: r.PERMIT_NUM,
    issued: day(r.ISSUE_DATE),
  }
  selector(row)
  return row
}
const query = (where) => ({
  where: [where],
  outFields: ['*'],
  returnGeometry: ['false'],
  orderByFields: ['OBJECTID ASC'],
  f: ['json'],
})
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const records = rows(JSON.parse(await readCapture('permit')))
  const captures = input.captures.captures
  if (records.length !== 1 || captures.length !== 1 || captures[0].name !== 'permit')
    throw invalidSourceRecord;
  const r = records[0],
    row = key(r),
    expected = query(selector(row))
  const request = captures[0].request,
    q = request?.multiValueQueryString
  if (
    input.captures.request_identifier != null ||
    input.captures.sourceUrl !==
      layer +
        '?where=' +
        encodeURIComponent(expected.where[0]).replaceAll("'", '%27').replaceAll('%20', '+') +
        '&outFields=*&returnGeometry=false&orderByFields=OBJECTID+ASC&f=json' ||
    captures[0].type !== 'json' ||
    captures[0].path !== 'captures/permit.json' ||
    request?.method !== 'GET' ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url' ||
    request.url !== layer ||
    Object.keys(q || {}).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
    )
  )
    throw invalidSourceRecord;

  const m =
    /^([1-9]\d*[A-Z]?) (?:(NE|SE|SW|NW|N|S|E|W)\.? )?([A-Z0-9 '-]+?) (RD|ROAD|DR|DRIVE|LN|LANE|TER|TERRACE|CT|COURT|AVE|AVENUE|ST|STREET|PL|PLACE|WAY|BLVD|BOULEVARD|CIR|CIRCLE|HWY|HIGHWAY)\.?(?: (NE|NW|SE|SW|N|S|E|W))?(?:,? (?:UNIT |APT |# ?|STE )([A-Z0-9-]+))?, ([A-Z][A-Z '-]+), FL(?: (32[45]\d{2})(?:-(\d{4}))?)?$/.exec(
      String(r.FIRST_LOCATION || '')
        .trim()
        .replace(/\s+/g, ' ')
        .toUpperCase(),
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/^(INLET BEACH|ALYS BEACH|ROSEMARY BEACH|SANTA ROSA BEACH|MIRAMAR BEACH|SEACREST|SEASIDE|WATERSOUND|GRAYTON BEACH)$/.test(
      m[7],
    ) ||
    /\b(UNASSIGNED|UNNAMED|NONE|MISSING|UNKNOWN|TBD|TBA|UNAVAILABLE|REDACTED|WITHHELD|EXEMPT|NOT AVAILABLE|PENDING|CONFIDENTIAL|VACANT|PO BOX|NO ADDRESS|N\/A|NULL|MULTIPLE|UNIT|APT|STE|SUITE|X+|TEST|NA)\b/.test(
      m[3],
    ) ||
    (m[6] && /^(0+|TBD|NA|NONE|UNKNOWN|X+)$/.test(m[6]))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      ROAD: 'Rd',
      DRIVE: 'Dr',
      LANE: 'Ln',
      TERRACE: 'Ter',
      COURT: 'Ct',
      AVENUE: 'Ave',
      STREET: 'St',
      PLACE: 'Pl',
      BOULEVARD: 'Blvd',
      CIRCLE: 'Cir',
      HIGHWAY: 'Hwy',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  const site = {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    route_number: null,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[8] || null,
    plus_four_postal_code: m[9] || null,
    county_name: 'Walton',
    state_code: 'FL',
    country_code: 'US',
  }
  if (r.EXPIRE_DATE != null && day(r.EXPIRE_DATE) < row.issued) throw invalidSourceRecord;
  const desc = String(r.DESCRIPTION_1 || '').trim()
  if (/\b(?:CONDO|CONDOMINIUM|MULTI[- ]?FAMILY)\b/i.test(desc) && !site.unit_identifier)
    throw invalidSourceRecord;
  for (const unit of desc.matchAll(/\b(?:APT|UNIT|SUITE|STE)\s+#?([A-Z0-9-]+)\b/gi)) {
    if (unit[1].toUpperCase() !== site.unit_identifier) throw invalidSourceRecord;
  }
  const item = {
    permit_number: row.permit_number,
    improvement_status: 'Permitted',
    permit_issue_date: row.issued,
    improvement_type: /Swimming Pool|Hot Tub|Spa Installation/i.test(desc)
      ? 'PoolSpaInstallation'
      : /Single Family|Residential Dwelling/i.test(desc)
        ? 'ResidentialConstruction'
        : /sandbag|seawall|bulkhead|dune walkover|shoreline|beach nourishment|revetment/i.test(desc)
          ? 'DockAndShore'
          : null,
    improvement_action: /^Addition To/i.test(desc)
      ? 'Addition'
      : /\breplace(?:ment)?\b/i.test(desc)
        ? 'Replacement'
        : /\brepair\b/i.test(desc)
          ? 'Repair'
          : null,
    application_received_date: null,
    permit_close_date: null,
    completion_date: null,
    contractor_type: null,
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', site)
  await emit('property_improvement', item)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')

  await emit('file', {
    name: [
      'Florida DEP Bureau of Beaches and Coastal Systems',
      r.PERM_TYPE_ID,
      r.PERMIT_NUM,
      desc,
      r.EXPIRE_DATE != null ? 'expires ' + day(r.EXPIRE_DATE) : null,
    ]
      .filter(Boolean)
      .join(' - '),
    original_url: r.SUMMARY_REPORT,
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
