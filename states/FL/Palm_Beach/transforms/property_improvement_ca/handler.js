// Florida DEP, Coastal Construction Control Line permits. PB is the Palm Beach monument prefix.
// GIS OBJECTIDs can be reassigned on reload. The printed permit number and issue date identify a permit.
const url = 'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/COASTAL_ENV_PERM/MapServer/1/query'
const scope = "FIRST_MONUMENT_DIRDIST LIKE 'PB-%' AND STATUS = 'Issued'"
function day(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return Date.parse(s)
}
function windowFor(from, to) {
  if (day(from) > day(to)) throw Error('Invalid issue date range')
  const end = new Date(day(to) + 86400000).toISOString().slice(0, 10)
  return scope + " AND ISSUE_DATE >= DATE '" + from + "' AND ISSUE_DATE < DATE '" + end + "'"
}
function lookup({ request_identifier: id, issue_date: date }) {
  if (typeof id !== 'string' || !/^(?:PB\d+|-[0-9]+)(?:[ A-Z0-9.-]*)$/.test(id) || id.trim() !== id)
    throw invalidSourceRecord;
  return windowFor(date, date) + " AND PERMIT_NUM = '" + id + "'"
}
function identity(a) {
  if (
    a.STATUS !== 'Issued' ||
    !/^PB-\d+\b/.test(a.FIRST_MONUMENT_DIRDIST) ||
    !Number.isSafeInteger(a.ISSUE_DATE)
  )
    throw Error('Missing or conflicting Palm Beach permit evidence')
  const row = {
    request_identifier: a.PERMIT_NUM,
    issue_date: new Date(a.ISSUE_DATE).toISOString().slice(0, 10),
  }
  lookup(row)
  return row
}
function single(data, where) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (lookup(identity(a)) !== where) throw Error('Conflicting permit number or date')
  return a
}
// Data credit: Florida Department of Environmental Protection, Bureau of Beaches and Coastal Systems.
function address(value) {
  const text = String(value || '')
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const m =
    /^([1-9]\d*[A-Z]?) (?:(NORTH|SOUTH|EAST|WEST|N|S|E|W|NW|NE|SW|SE) )?([A-Z0-9' -]+?) ([A-Z]+)(?: (?:UNIT |APT |# ?)([A-Z0-9-]+))?, *([A-Z' -]+?)(?:, *FL(?:ORIDA)?(?: (\d{5})(?:-(\d{4}))?)?)?$/.exec(
      text,
    )
  if (
    !m ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|NONE|NULL|VACANT|REDACTED|CONFIDENTIAL|NOT ASSIGNED|NO ADDRESS|UNAVAILABLE|COUNTY|AND|OR|TO)\b/.test(
      m[5] || '',
    ) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|NONE|NULL|VACANT|REDACTED|CONFIDENTIAL|NOT ASSIGNED|NO ADDRESS|UNAVAILABLE|AND|OR|TO|UNIT|APT|STE|BLDG|N|S|E|W|NW|NE|SE|SW)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|TBD|NONE|NULL|COUNTY|UNINCORPORATED)\b/.test(m[6]) ||
    m[7] === '00000' ||
    /^(?:0+|-+)$/.test(m[5] || '') ||
    !/[A-Z]/.test(m[3]) ||
    !/[A-Z]/.test(m[6]) ||
    /\b(?:UNK|UNNAMED|UNDETERMINED|NO SITUS|NO STREET|NOT AVAILABLE|PENDING|TBA|UNASSIGNED|UNKNOWN|PLACEHOLDER|ADDRESS NOT FOUND)\b/.test(
      text,
    )
  )
    throw invalidSourceRecord;
  const suffix = {
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    RD: 'Rd',
    ROAD: 'Rd',
    DR: 'Dr',
    DRIVE: 'Dr',
    AVE: 'Ave',
    AVENUE: 'Ave',
    LN: 'Ln',
    LANE: 'Ln',
    CT: 'Ct',
    COURT: 'Ct',
    ST: 'St',
    STREET: 'St',
    WAY: 'Way',
    PL: 'Pl',
    PLACE: 'Pl',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    HWY: 'Hwy',
    HIGHWAY: 'Hwy',
    TER: 'Ter',
    TERRACE: 'Ter',
  }[m[4]]
  if (!suffix) throw Error('Unresolved DEP street suffix')
  return {
    street_number: m[1],
    street_name: m[3],
    street_suffix_type: suffix,
    street_pre_directional_text: { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' }[m[2]] || m[2] || null,
    street_post_directional_text: null,
    unit_identifier: m[5] || null,
    city_name: m[6],
    postal_code: m[7] || null,
    plus_four_postal_code: m[8] || null,
    state_code: 'FL',
    country_code: 'US',
    county_name: 'Palm Beach',
    route_number: null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    Object.keys(q || {}).length !== 4 ||
    Object.values(q).some((a) => !Array.isArray(a) || a.length !== 1) ||
    q.outFields?.[0] !== '*' ||
    q.f?.[0] !== 'json' ||
    q.returnGeometry?.[0] !== 'false'
  )
    throw invalidSourceRecord;
  const a = single(JSON.parse(await readCapture('permit')), q.where?.[0])
  const { request_identifier: permit_number, issue_date: permit_issue_date } = identity(a)
  const site = address(a.FIRST_LOCATION)
  const description = (a.DESCRIPTION_1 || '').trim()
  // Only a specific activity can establish the work type. Issue and expiry do not document completion.
  const improvement_type = /^Fences?\b/i.test(description)
    ? 'Fencing'
    : /^Demolition\b/i.test(description)
      ? 'Demolition'
      : /^(?:Dune Walkover|Sandbag Structure|Seawall|Bulkhead|Revetment|Beach Nourishment|Sand Removal or Relocation)\b/i.test(
            description,
          )
        ? 'DockAndShore'
        : /^Fill$/i.test(description)
          ? 'SiteDevelopment'
          : /^Vegetation Removal/i.test(description)
            ? 'VegetationRemoval'
            : null
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + type })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  async function emit(name, data) {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await emit('normalized_address', site)
  await emit('property_improvement', {
    permit_number,
    permit_issue_date,
    improvement_status: 'Permitted',
    improvement_type,
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (a.SUMMARY_REPORT) {
    if (
      !/^https:\/\/prodapps\.dep\.state\.fl\.us\/bcms\/secure\/PermitDetails\/getPermit\/\d+$/.test(
        a.SUMMARY_REPORT,
      )
    )
      throw Error('Invalid DEP report link')
    await emit('file', {
      name:
        'Florida Department of Environmental Protection, Bureau of Beaches and Coastal Systems — permit ' +
        permit_number,
      original_url: a.SUMMARY_REPORT,
    })
    await link('property_improvement_has_file', 'property_improvement', 'file')
  }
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
