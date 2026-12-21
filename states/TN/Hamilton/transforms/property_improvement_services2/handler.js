const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const suffix = {
  RD: 'Rd',
  ROAD: 'Rd',
  DRIVE: 'Dr',
  DR: 'Dr',
  ST: 'St',
  STREET: 'St',
  LN: 'Ln',
  LANE: 'Ln',
  WAY: 'Way',
  BLVD: 'Blvd',
  AVE: 'Ave',
  AV: 'Ave',
  AVENUE: 'Ave',
  CT: 'Ct',
  COURT: 'Ct',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  PL: 'Pl',
  PLACE: 'Pl',
  TRL: 'Trl',
  TRAIL: 'Trl',
  TER: 'Ter',
  TERRACE: 'Ter',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  PIKE: 'Pike',
  LOOP: 'Loop',
  XING: 'Xing',
  CV: 'Cv',
  PT: 'Pt',
  TRCE: 'Trce',
  RUN: 'Run',
  PATH: 'Path',
  SQ: 'Sq',
  WALK: 'Walk',
  RDG: 'Rdg',
  BND: 'Bnd',
}
const bad =
  /\b(?:UNAVAILABLE|UNADDRESSED|UNASSIGNED|UNKNOWN|UNK|UNNAMED|NONE|NULL|N\/?A|TBD|TBA|PENDING|TEST|PLACEHOLDER|VACANT|NOT (?:ASSIGNED|AVAILABLE)|NO ADDRESS|INVALID|UNDEFINED|UNDETERMINED)\b/
function site(value) {
  const raw = clean(value)
  const m =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9][A-Z0-9 '-]*?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)| (\d+[A-Z]?))?$/.exec(
      raw,
    )
  if (!m || bad.test(raw)) throw Error('Missing or invalid property address')
  const parts = m[2].split(' '),
    unit = m[3] || m[4] || null
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = suffix[parts.pop()]
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const name = parts.join(' ')
  if (
    !type ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BOX|BLDG|LOT|AND|OR|\d+)\b/.test(name) ||
    parts.some((p) => dir.test(p)) ||
    (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'TN',
    county_name: 'Hamilton',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}

const layer =
  'https://services2.arcgis.com/OIAIimblRxPs0xxc/arcgis/rest/services/Permits_Permitted_to_Contractor/FeatureServer/0/query'
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms % 86400000 || ms > Date.now())
    throw invalidSourceRecord;
  return new Date(ms).toISOString().slice(0, 10)
}
function identity(a) {
  if (typeof a.permitnum !== 'string' || !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(a.permitnum))
    throw Error('Missing permit number')
  return { permitnum: a.permitnum, issueddate: day(a.issueddate) }
}
function dateOnly(d) {
  if (
    typeof d !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw invalidSourceRecord;
  return Date.parse(d)
}
function selector(row) {
  const date = dateOnly(row.issueddate)
  if (
    Object.keys(row).sort().join() !== 'issueddate,permitnum' ||
    identity({ permitnum: row.permitnum, issueddate: date }).issueddate !== row.issueddate
  )
    throw invalidSourceRecord;
  return "permitnum='" + row.permitnum + "' AND issueddate=DATE '" + row.issueddate + "'"
}
function record(d, where) {
  if (d.error || d.exceededTransferLimit || d.features?.length !== 1)
    throw invalidSourceRecord;
  const a = d.features[0].attributes
  if (
    selector(identity(a)) !== where ||
    a.issuedyear !== new Date(a.issueddate).getUTCFullYear() ||
    a.issuedmonth !== new Date(a.issueddate).getUTCMonth() + 1
  )
    throw invalidSourceRecord;
  const addr = site(a.originaladdress1),
    city = clean(a.originalcity),
    zip = clean(a.originalzip)
  if (
    clean(a.originalstate) !== 'TN' ||
    bad.test(city) ||
    !/^([A-Z][A-Z '-]+)$/.test(city) ||
    !/^37\d{3}$/.test(zip)
  )
    throw Error('Invalid original permit site')
  if (clean(a.originaladdress2)) {
    const unit = /^(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(
      clean(a.originaladdress2),
    )?.[1]
    if (
      !unit ||
      bad.test(unit) ||
      /^0+$/.test(unit) ||
      (addr.unit_identifier && addr.unit_identifier !== unit)
    )
      throw invalidSourceRecord;
    addr.unit_identifier = unit
  }
  return { a, addr: { ...addr, city_name: city, postal_code: zip } }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const requests = {}
  for (const c of caps) {
    if (!input.capture_documents?.[c.name] || requests[c.name] || c.request.method !== 'GET')
      throw Error('Missing or invalid source capture')
    requests[c.name] = c.request
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, input.capture_documents[c.name])
  }
  async function emit(type, value, key = type, ...refs) {
    await writeJson(key, value)
    for (const ref of refs) await link(type + '_has_source_http_request', key, 'source_http_request_' + ref)
  }

  const r = requests.permit,
    q = r?.multiValueQueryString
  if (
    caps.length !== 1 ||
    r?.url !== layer ||
    Object.keys(q).sort().join() !== 'f,outFields,returnGeometry,where' ||
    q.where?.length !== 1 ||
    q.f.join() !== 'json' ||
    q.outFields.join() !== '*' ||
    q.returnGeometry.join() !== 'false'
  )
    throw Error('Invalid Chattanooga permit evidence')
  const { a, addr } = record(JSON.parse(await readCapture('permit')), q.where[0])
  const issue = day(a.issueddate),
    start = a.applieddate == null ? null : day(a.applieddate),
    finish = a.completeddate == null ? null : day(a.completeddate)
  if ((start && start > issue) || (finish && finish < issue)) throw Error('Conflicting permit dates')
  const types = {
    'ELECTRICAL PERMIT': 'Electrical',
    'PLUMBING PERMIT': 'Plumbing',
    'GAS PERMIT': 'GasInstallation',
    'MECHANICAL PERMIT': 'MechanicalHVAC',
    'COMMERCIAL BUILDING PERMIT': 'CommercialConstruction',
    'RESIDENTIAL BUILDING PERMIT': 'ResidentialConstruction',
    'DEMOLITION PERMIT': 'Demolition',
  }
  const type = types[clean(a.permitclass)] || null
  const desc = clean(a.description),
    status = clean(a.statuscurrent)
  const action = /^REPAIR\b/.test(desc)
    ? 'Repair'
    : /^(?:REPLACE|REPLACEMENT|CHANGE OUT)\b/.test(desc)
      ? 'Replacement'
      : /\bNEW (?:CONSTRUCTION|HVAC|WATER HEATER|POOL HOUSE)\b/.test(desc)
        ? 'New'
        : /\bADDITION$/.test(desc)
          ? 'Addition'
          : /^(?:REMODEL|RENOVATE|ALTERATION)\b/.test(desc)
            ? 'Alteration'
            : type === 'Demolition'
              ? 'Remove'
              : null
  const improvement = {
    permit_number: a.permitnum,
    application_received_date: start,
    permit_issue_date: issue,
    completion_date: finish,
    improvement_type: type,
    improvement_action: action,
    improvement_status:
      {
        ACTIVE: 'Permitted',
        ISSUED: 'Permitted',
        COMPLETE: 'Completed',
        COMPLETED: 'Completed',
        CANCELLED: 'Cancelled',
        VOID: 'Cancelled',
        'ON HOLD': 'OnHold',
      }[status] || null,
    contractor_type:
      ['Electrical', 'GasInstallation', 'Plumbing', 'MechanicalHVAC'].includes(type) &&
      clean(a.contractorcompanyname)
        ? 'Specialist'
        : null,
  }
  if (a.fee != null) {
    if (!Number.isFinite(a.fee) || a.fee < 0) throw Error('Invalid permit fee')
    improvement.fee = a.fee
  }
  const entity = (type, value) => emit(type, value, type, 'permit')
  await entity('property_improvement', improvement)
  await entity('normalized_address', addr)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await entity('file', {
    name: 'Chattanooga issued permit ' + a.permitnum,
    original_url:
      layer +
      '?where=' +
      encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (clean(a.contractorcompanyname) && !bad.test(clean(a.contractorcompanyname))) {
    await entity('company', { name: a.contractorcompanyname.trim(), sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
    const digits = clean(a.contractorphone)
      .replace(/[(). -]/g, '')
      .replace(/^1(?=\d{10}$)/, '')
    const phone_number = /^[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? '+1' + digits : null
    const email_address = /^[\w.+-]+@[\w.-]+\.[A-Za-z]+$/.test(a.contractoremail?.trim())
      ? a.contractoremail.trim()
      : null
    if (phone_number || email_address) {
      await entity('communication', { phone_number, email_address })
      await link('company_has_communication', 'company', 'communication')
    }
  }
  if (typeof a.pin === 'string' && /^\d{3}[A-Z]? [A-Z]? \d{3}(?:\.\d{2})?$/.test(a.pin)) {
    await entity('parcel', { parcel_identifier: a.pin })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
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
