// City of Homewood, AL EnerGov permit transform. Reads only this source's prepared captures.
const host = 'cityofhomewoodal-energovweb.tylerhost.net'
const root = 'https://' + host + '/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  'Tyler-TenantUrl': 'cityofhomewoodalprod',
  'Tyler-Tenant-Culture': 'en-US',
}
const state = 'AL'
// Mailing cities printed for addresses in this jurisdiction. Others are left blank.
const cities = ['HOMEWOOD', 'BIRMINGHAM']
const standardOffset = 6
const excluded =
  /Code (?:Case|Violation|Enforcement)|License|Registration|Appeal|Administrative|Zoning|Certificate of Occupancy|Business|Special Event|Rental|Yard Sale/i
// Jefferson County parcel numbers: 16 digits, or the same digits printed 2-2-2-1-3-3.3.
function parcelId(s) {
  if (/^\d{16}$/.test(s)) return s
  const m = /^(\d\d)-(\d\d)-(\d\d)-(\d)-(\d{3})-(\d{3})\.(\d{3})$/.exec(s)
  return m ? m.slice(1).join('') : null
}
// Permit type → lexicon improvement type, first match wins. Unlisted types fail the
// transform so a new portal type is reviewed before it is mapped.
const kinds = [
  [/DEMOLI/, 'Demolition', 'Remove'],
  [/TREE REMOVAL/, 'VegetationRemoval', 'Remove'],
  [/SPRINKLER|FIRE ALARM|FIRE SUPPRESSION|^FIRE\b/, 'FireProtectionSystem'],
  [/LAND DISTURBANCE|LAND DEVELOPMENT|GRADING/, 'SiteDevelopment'],
  [/ELECTRIC|LOW VOLTAGE/, 'Electrical'],
  [/MECHANICAL|HVAC/, 'MechanicalHVAC'],
  [/PLUMBING/, 'Plumbing'],
  [/\bGAS\b/, 'GasInstallation'],
  [/ROOF/, 'Roofing'],
  [/FENCE/, 'Fencing'],
  [/\bPOOL\b|\bSPA\b/, 'PoolSpaInstallation'],
  [/WINDOWS|SIDING|DOORS/, 'ExteriorOpeningsAndFinishes'],
  [/SOLAR/, 'Solar'],
  [/^ADDITION\b/, 'BuildingAddition', 'Addition'],
  [/^NEW HOME\b|^NEW CONSTRUCTION - RESIDENTIAL/, 'ResidentialConstruction', 'New'],
  [/^NEW CONSTRUCTION - (?:NON-RESIDENTIAL|COMMERCIAL)/, 'CommercialConstruction', 'New'],
  [/^REMODEL\b/, 'GeneralBuilding', 'Alteration'],
  [/^REPAIR\b/, 'GeneralBuilding', 'Repair'],
  [/^BUILDING \(RESIDENTIAL\)$/, 'ResidentialConstruction'],
  [/^BUILDING \(COMMERCIAL\)$/, 'CommercialConstruction'],
  [
    /ACCESSORY STRUCTURE|\bDECK\b|\bSIGN\b|\bTENT\b|CELL TOWER|LANDSCAPE\/HARDSCAPE|RETAINING WALL/,
    'GeneralBuilding',
  ],
]
function classify(type) {
  const hit = kinds.find(([re]) => re.test(type))
  return hit ? { type: hit[1], action: hit[2] ?? null } : null
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
function utcOffset(t) {
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  return t >= sunday(2, 8, 2 + standardOffset) && t < sunday(10, 1, 1 + standardOffset)
    ? standardOffset - 1
    : standardOffset
}
// The portal prints 01/01/1900 for a missing date. Treat dates before 1990 as missing.
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  if (!Number.isFinite(t) || !/Z$/.test(value)) throw Error('Unsupported permit timestamp')
  if (new Date(t).getUTCFullYear() < 1990) return null
  return new Date(t - utcOffset(t) * 3600000).toISOString().slice(0, 10)
}
const suffix = {
  RD: 'Rd',
  ROAD: 'Rd',
  DR: 'Dr',
  DRIVE: 'Dr',
  LN: 'Ln',
  LANE: 'Ln',
  CT: 'Ct',
  COURT: 'Ct',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  ST: 'St',
  STREET: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  AVENUE: 'Ave',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  PL: 'Pl',
  PLACE: 'Pl',
  WAY: 'Way',
  CV: 'Cv',
  TRL: 'Trl',
  TRAIL: 'Trl',
  TER: 'Ter',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  PIKE: 'Pike',
  HWY: 'Hwy',
  LOOP: 'Loop',
  PT: 'Pt',
  XING: 'Xing',
  WALK: 'Walk',
  SQ: 'Sq',
  PASS: 'Pass',
  PATH: 'Path',
  RUN: 'Run',
  BND: 'Bnd',
  HL: 'Hl',
  TRCE: 'Trce',
  RDG: 'Rdg',
  VW: 'Vw',
  ALY: 'Aly',
  EXPY: 'Expy',
  CRES: 'Cres',
  CRK: 'Crk',
  GLN: 'Gln',
  HOLW: 'Holw',
  LNDG: 'Lndg',
  MDWS: 'Mdws',
  PLZ: 'Plz',
  SPGS: 'Spgs',
  CRST: 'Crst',
  CTR: 'Ctr',
  TRCES: 'Trce',
  OVAL: 'Oval',
}
const placeholder =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNDETERMINED|UNINCORPORATED|NOT AVAILABLE|PENDING|UNNAMED|TBD|TBA|NO ADDRESS|NONE|NULL|INVALID|VACANT|TEST|N\/A)\b/
// Returns a normalized address, or null when the record's own site address cannot be
// read without guessing (no street number, a range, a placeholder or an unknown suffix).
function siteAddress(r) {
  const a = r.MainAddressInfo
  if (
    !a ||
    a.AddressType !== 'Location' ||
    a.AddressProtected ||
    a.GeneralDelivery ||
    a.POBox ||
    a.RuralRoute ||
    clean(a.AddressLine3) ||
    (clean(a.State) && upper(a.State) !== state)
  )
    return null
  const line = upper(
    [a.AddressLine1, a.PreDirection, a.AddressLine2, a.StreetType, a.PostDirection]
      .map(clean)
      .filter(Boolean)
      .join(' '),
  ).replace(/\./g, '')
  // New subdivisions put the plat lot in Unit/Suite. A lot is not a unit of the street address.
  const unit = /^LOT [A-Z0-9-]+$/.test(upper(a.UnitOrSuite)) ? '' : upper(a.UnitOrSuite)
  if ([line, unit, a.City].some((x) => placeholder.test(upper(x)))) return null
  const part = line.match(
    /^([1-9]\d{0,6}[A-Z]?) (.+?)(?: (?:#|UNIT |APT |SUITE |STE )([A-Z0-9]+))?$/,
  )
  if (!part) return null
  const units = [part[3], unit].filter(Boolean)
  if (new Set(units).size > 1 || units.some((x) => !/^(?!0+$)[A-Z0-9-]+$/.test(x))) return null
  const words = part[2].split(' ')
  const dirs = {
    N: 'N',
    E: 'E',
    W: 'W',
    S: 'S',
    NE: 'NE',
    NW: 'NW',
    SE: 'SE',
    SW: 'SW',
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
  }
  const dir = { test: (w) => Object.hasOwn(dirs, w) }
  const post = words.length > 2 && dir.test(words.at(-1)) ? dirs[words.pop()] : null
  const type = suffix[words.at(-1)] ?? null
  if (type) words.pop()
  const pre = words.length > 1 && dir.test(words[0]) ? dirs[words.shift()] : null
  const name = words.join(' ')
  // Numbered highways have no suffix: HIGHWAY 42 is street_name HIGHWAY 42, route 42.
  const highway = /^(?:(?:US|GA|AL|STATE) )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)
  if (
    (!type && !highway) ||
    (type && /\b(?:HIGHWAY|HWY|ROUTE)\b/.test(name)) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    (!highway && /\d/.test(name.replace(/\b\d+(?:ST|ND|RD|TH)\b/g, ''))) ||
    /\b(?:APT|LOT|UNIT|STE|SUITE|BLDG|AND|OR|BOX)\b/.test(name) ||
    words.some((s, i) => i > 0 && i < words.length - 1 && suffix[s])
  )
    return null
  const postal = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(a.PostalCode))
  const city = upper(a.City)
  return {
    street_number: part[1],
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: units[0] || null,
    city_name: cities.includes(city) ? city : null,
    // Older migrated records leave State blank. Never fill it from the portal's jurisdiction.
    state_code: clean(a.State) ? state : null,
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
    route_number: highway?.[1] ?? null,
  }
}
function action(r) {
  const d = upper(r.Description)
  return /\bDEMOLI/.test(d)
    ? 'Remove'
    : /\bNEW (?:CONSTRUCTION|HOME|SINGLE FAMILY|RESIDENCE|BUILD)/.test(d)
      ? 'New'
      : /\b(?:REPLACE|REPLACING|REPLACEMENT|CHANGE ?OUT)\b/.test(d)
        ? 'Replacement'
        : /\bADDITION\b/.test(d)
          ? 'Addition'
          : /\b(?:REMODEL|RENOVAT\w*|ALTERATION)\b/.test(d)
            ? 'Alteration'
            : /\bREPAIR\b/.test(d)
              ? 'Repair'
              : null
}
const statuses = {
  ISSUED: 'Permitted',
  'FEES PAID': 'Permitted',
  ACTIVE: 'Permitted',
  APPROVED: 'Permitted',
  FINALED: 'Completed',
  FINAL: 'Completed',
  COMPLETE: 'Completed',
  COMPLETED: 'Completed',
  CLOSED: 'Completed',
  'CERTIFICATE OF OCCUPANCY ISSUED': 'Completed',
  CANCELLED: 'Cancelled',
  CANCELED: 'Cancelled',
  VOID: 'Cancelled',
  VOIDED: 'Cancelled',
  WITHDRAWN: 'Cancelled',
  REVOKED: 'Cancelled',
  'ON HOLD': 'OnHold',
  'STOP WORK ORDER': 'OnHold',
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, name, value, source = 'permit') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }
  if (input.captures.captures.length !== 4) throw Error('Unexpected permit captures')
  const data = {}
  let id
  for (const [name, route] of [
    ['permit', 'permits/permitdetail'],
    ['fees', 'entity/fees/search/summary'],
    ['contacts', 'entity/contacts/search/search'],
    ['inspections', 'entity/inspections/search/search'],
  ]) {
    const request = input.captures.captures.find((c) => c.name === name)?.request
    const payload = JSON.parse(await readCapture(name))
    const key = request?.json?.EntityId
    if (
      request?.url !== root + route ||
      request.method !== 'POST' ||
      request.json.ModuleId !== 1 ||
      !guid.test(key) ||
      (id && id !== key)
    )
      throw Error('Conflicting permit request')
    id = key
    if (
      !payload.Success &&
      !(name !== 'permit' && payload.StatusCode === 204 && payload.Result === null)
    )
      throw Error('Missing permit response')
    data[name] = payload.Result ?? []
    if (
      ['contacts', 'inspections'].includes(name) &&
      (!Array.isArray(data[name]) ||
        (name === 'contacts'
          ? data[name].length !== (payload.TotalFound ?? 0)
          : data[name].filter((x) => x.InspectionId).length !== (payload.TotalFound ?? 0)) ||
        data[name].some(
          (row) => row.ModuleId !== 1 || row.EntityId?.toLowerCase() !== id.toLowerCase(),
        ))
    )
      throw Error('Incomplete or conflicting ' + name)
    // The CLI omits the public tenant routing headers from the capture manifest; replay needs them.
    const source = 'source_http_request_' + name
    await writeJson(source, { ...request, headers: { ...request.headers, ...tenant } })
    const doc = input.capture_documents?.[name]
    if (!doc) throw Error('Missing embedded document')
    await link('source_http_request_has_source_document', source, doc)
  }
  const r = data.permit
  if (
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    r.Issued !== true ||
    !/^[A-Z0-9][-A-Z0-9.]* *$/i.test(r.PermitNumber || '') ||
    excluded.test(String(r.PermitType ?? ''))
  )
    throw Error('Invalid permit detail')
  const issued = localDay(r.IssueDate)
  if (!issued) throw Error('Missing permit issue date')
  const applied = localDay(r.ApplyDate)
  const closed = localDay(r.FinalizeDate)
  if ((applied && applied > issued) || (closed && closed < issued))
    throw Error('Conflicting permit dates')
  const { TotalFee, TotalPaidFee, TotalUnpaidFee } = data.fees
  if (
    ![TotalFee, TotalPaidFee, TotalUnpaidFee].every(Number.isFinite) ||
    TotalFee < 0 ||
    Math.round(TotalFee * 100) !== Math.round((TotalPaidFee + TotalUnpaidFee) * 100)
  )
    throw Error('Missing or conflicting permit fees')
  const inspections = []
  for (const x of data.inspections) {
    // Rows without an InspectionId are the permit's required inspections, not yet requested.
    if (!x.InspectionId) continue
    if (x.EntityNumber !== r.PermitNumber) throw Error('Inspection conflicts with permit')
    const v = { permit_number: clean(r.PermitNumber) }
    if (x.InspectionNumber) v.inspection_number = clean(x.InspectionNumber)
    const requested = localDay(x.RequestedDate)
    const scheduled = localDay(x.ScheduledStartDate)
    const done = localDay(x.ActualDate)
    if (requested) v.requested_date = requested
    if (scheduled) v.scheduled_date = scheduled
    if (done) {
      v.completed_date = done
      const t = Date.parse(x.ActualDate)
      v.completed_time = new Date(t - utcOffset(t) * 3600000).toISOString().slice(11, 23)
    }
    v.inspection_status = x.IsCancelledFlag
      ? 'Cancelled'
      : x.IsSuccessFlag
        ? 'Passed'
        : x.IsFailureFlag
          ? 'Failed'
          : {
              PASSED: 'Passed',
              PASS: 'Passed',
              FAILED: 'Failed',
              FAIL: 'Failed',
              SCHEDULED: 'Scheduled',
              PENDING: 'Pending',
              CANCELLED: 'Cancelled',
            }[upper(x.InspectionStatus)] || null
    inspections.push({ v, final: /\bFINAL\b/i.test(x.InspectionType ?? '') })
  }
  const finals = inspections
    .filter((x) => x.final && x.v.completed_date && x.v.inspection_status === 'Passed')
    .map((x) => x.v.completed_date)
    .sort()
  const kind = classify(upper(r.PermitType))
  if (!kind) throw Error('Unsupported improvement type: ' + clean(r.PermitType))
  const site = siteAddress(r)
  const pin = parcelId(clean(r.MainParcelNumber || r.MainAddressInfo?.ParcelNumber))
  // The Property Improvement group requires the permit's own site address.
  if (!site) throw Error('Missing or unreadable permit site address')
  const improvement = 'property_improvement'
  await emit(improvement, improvement, {
    permit_number: clean(r.PermitNumber),
    fee: TotalFee,
    ...(finals.length ? { final_inspection_date: finals.at(-1) } : {}),
    permit_issue_date: issued,
    ...(applied ? { application_received_date: applied } : {}),
    ...(closed ? { permit_close_date: closed } : {}),
    improvement_type: kind.type,
    improvement_action: kind.action ?? action(r),
    improvement_status: statuses[upper(r.PermitStatus)] ?? null,
    // Contacts are kept in the capture. A contractor's identity needs licensing evidence.
    contractor_type: null,
    completion_date: null,
  })
  await link(
    'property_improvement_has_source_http_request',
    improvement,
    'source_http_request_fees',
  )
  for (const [i, x] of inspections.entries()) {
    const key = 'inspection_' + i
    await emit('inspection', key, x.v, 'inspections')
    await link('property_improvement_has_inspection', improvement, key)
  }
  if (finals.length)
    await link(
      'property_improvement_has_source_http_request',
      improvement,
      'source_http_request_inspections',
    )
  await emit('normalized_address', 'normalized_address', site)
  await link('property_improvement_has_address', improvement, 'normalized_address')
  if (pin) {
    await emit('parcel', 'parcel', { parcel_identifier: pin })
    await link('parcel_has_property_improvement', 'parcel', improvement)
  }
}
