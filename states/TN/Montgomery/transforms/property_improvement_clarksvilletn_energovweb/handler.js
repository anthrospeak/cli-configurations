const root = 'https://clarksvilletn-energovweb.tylerhost.net/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  'Tyler-TenantUrl': 'home',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
const title = (s) => s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (v) => v.toUpperCase())
// EnerGov detail uses UTC. Clarksville observes US Central time.
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  const y = +value.slice(0, 4)
  if (!Number.isFinite(t) || !/Z$/.test(value) || y < 2007) throw Error('Unsupported permit timestamp')
  return new Date(t - localOffset(t) * 3600000).toISOString().slice(0, 10)
}
function localOffset(t) {
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) => Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 8) && t < sunday(10, 1, 7) ? 5 : 6
  return hours
}
const suffix = {
  RD: 'Rd',
  DR: 'Dr',
  LN: 'Ln',
  CT: 'Ct',
  CIR: 'Cir',
  ST: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  BLVD: 'Blvd',
  PL: 'Pl',
  WAY: 'Way',
  CV: 'Cv',
  TRL: 'Trl',
  TER: 'Ter',
  PKWY: 'Pkwy',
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
  ROAD: 'Rd',
  STREET: 'St',
  DRIVE: 'Dr',
  LANE: 'Ln',
  COURT: 'Ct',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  BOULEVARD: 'Blvd',
}
function address(line, city, state = 'TN', zip = '', unit = '') {
  const placeholder =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNDETERMINED|UNDEFINED|UNINCORPORATED|NOT AVAILABLE|PENDING|UNAVAILABLE|UNNAMED|UNADDRESSED|TBD|TBA|NO ADDRESS|NOT ASSIGNED|NONE|NULL|INVALID|VACANT|TEST|NA|N\/A)\b/
  if ([line, city, unit].some((x) => placeholder.test(upper(x)))) throw invalidSourceRecord;
  const street = upper(line).replace(/\./g, '')
  const part = street.match(
    /^(\d+[A-Z]?) (?:#([A-Z0-9]+) )?(.+?)(?: (?:#|UNIT |APT |SUITE |STE )([A-Z0-9]+))?$/,
  )
  if (
    !part ||
    !/[1-9]/.test(part[1]) ||
    !/^[A-Z][A-Z '-]+$/.test(upper(city)) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw Error('Missing street number or city')
  if (part[2] && part[4]) throw Error('Multiple unit designators')
  const units = [part[2], part[4], upper(unit)].filter(Boolean)
  if (new Set(units).size > 1 || units.some((x) => !/^(?!0+$)[A-Z0-9]+$/.test(x)))
    throw Error('Conflicting unit')
  const words = part[3].split(' ')
  const dir = /^(?:N|E|W|S|NE|NW|SE|SW)$/
  const post = words.length > 2 && dir.test(words.at(-1)) ? words.pop() : null
  const type = suffix[words.pop()]
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  if (
    !type ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|LOT|UNIT|STE|SUITE|BLDG|AND|OR|BOX|\d+)\b/.test(name) ||
    words.some((s, i) => i > 0 && i < words.length - 1 && suffix[s])
  )
    throw invalidSourceRecord;
  const postal = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(upper(zip))
  if (zip && !postal) throw Error('Invalid ZIP')
  return {
    street_number: part[1],
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: units[0] || null,
    city_name: upper(city),
    state_code: state,
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
    route_number: null,
  }
}

function permitSite(r) {
  const a = r.MainAddressInfo
  if (
    !a ||
    a.AddressType !== 'Location' ||
    a.AddressProtected ||
    a.GeneralDelivery ||
    a.POBox ||
    a.CompSite ||
    a.RuralRoute ||
    clean(a.AddressLine3) ||
    upper(a.State) !== 'TN' ||
    (a.County && !/^MONTGOMERY( COUNTY)?$/.test(upper(a.County))) ||
    !clean(a.PostalCode) ||
    // Some public records put the complete street in AddressLine1.
    (clean(a.AddressLine2)
      ? !/^[1-9]\d*[A-Z]?$/i.test(clean(a.AddressLine1))
      : !/^[1-9]\d*[A-Z]? .+/i.test(clean(a.AddressLine1)) ||
        clean(a.PreDirection) ||
        clean(a.PostDirection) ||
        clean(a.StreetType)) ||
    [a.PreDirection, a.PostDirection].some((x) => clean(x) && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(upper(x)))
  )
    throw invalidSourceRecord;
  const line = [a.AddressLine1, a.PreDirection, a.AddressLine2, a.StreetType, a.PostDirection]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const unit = clean(a.UnitOrSuite)
  const label = [line, unit ? 'Unit/Suite: ' + unit : '', a.City, a.State, a.PostalCode].join(' ')
  if (upper(r.MainAddress.replace(/,/g, '')) !== upper(label)) throw Error('Conflicting permit address')
  return { ...address(line, a.City, upper(a.State), a.PostalCode, unit), county_name: 'Montgomery' }
}
function classification(r) {
  const type = upper(r.PermitType),
    desc = upper(r.Description),
    work = upper(r.WorkClassName)

  if (
    /Miscellaneous Applications|Code Violation|Certificate of Occupancy|License|Registration|Appeal|Administrative|Zoning Verification/i.test(
      type,
    )
  )
    throw Error('Administrative case is not a permit')
  const improvement_type = /DEMOLITION/.test(type)
    ? 'Demolition'
    : /^DECK PERMIT$/.test(type)
      ? 'GeneralBuilding'
      : /ELECTRICAL/.test(type)
        ? 'Electrical'
        : /MECHANICAL|HVAC/.test(type)
          ? 'MechanicalHVAC'
          : /PLUMBING/.test(type)
            ? 'Plumbing'
            : /SPRINKLER|FIRE SUPPRESSION/.test(type)
              ? 'FireProtectionSystem'
              : /SINGLE FAMILY|RESIDENTIAL/.test(type)
                ? 'ResidentialConstruction'
                : /COMMERCIAL BUILDING/.test(type)
                  ? 'CommercialConstruction'
                  : /POOL/.test(type)
                    ? 'PoolSpaInstallation'
                    : /RETAINING WALL|SIGN PERMIT/.test(type)
                      ? 'GeneralBuilding'
                      : null
  if (!improvement_type) throw Error('Unsupported improvement type')
  const improvement_action =
    improvement_type === 'Demolition'
      ? 'Remove'
      : /CHANGING EXISTING/.test(desc)
        ? 'Alteration'
        : /^TO BUILD A DECK/.test(desc)
          ? 'New'
          : /CHANGE OUT/.test(type) ||
              /REMOVE .+ AND CONVERT TO/.test(desc) ||
              /\b(REPLACE|REPLACING|REPLACEMENT)\b/.test(desc)
            ? 'Replacement'
            : /NEW CONSTRUCTION|NEW SINGLE FAMILY/.test(type) ||
                work === 'NEW CONSTRUCTION' ||
                /^INSTALLATION OF (?:A )?\d+ KW GENERATOR/.test(desc)
              ? 'New'
              : /\bREPAIR\b/.test(desc)
                ? 'Repair'
                : /\bADDITION\b/.test(work)
                  ? 'Addition'
                  : /\b(REMODEL|ALTERATION)\b/.test(desc)
                    ? 'Alteration'
                    : null
  return { improvement_type, improvement_action }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, name, value, source = 'permit') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }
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
      throw invalidSourceRecord;
    id = key
    if (
      !payload.Success &&
      !(name !== 'permit' && payload.StatusCode === 204 && payload.Result === null)
    )
      throw invalidSourceRecord;
    data[name] = payload.Result ?? []
    if (
      ['contacts', 'inspections'].includes(name) &&
      (!Array.isArray(data[name]) ||
        (name === 'contacts'
          ? data[name].length !== (payload.TotalFound ?? 0)
          : data[name].filter((x) => x.InspectionId).length !== (payload.TotalFound ?? 0)) ||
        data[name].some((row) => row.ModuleId !== 1 || row.EntityId?.toLowerCase() !== id.toLowerCase()))
    )
      throw invalidSourceRecord;
    // CLI 2.7 omits public tenant routing headers from the manifest. Replay requires them.
    const source = 'source_http_request_' + name
    await writeJson(source, {
      ...request,
      headers: { ...request.headers, ...tenant },
    })
    const doc = input.capture_documents?.[name]
    if (!doc) throw Error('Missing embedded document')
    await link('source_http_request_has_source_document', source, doc)
  }
  const { permit: r, contacts } = data
  if (
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    r.Issued !== true ||
    !/^[-A-Z0-9.]+ *$/i.test(r.PermitNumber || '') ||
    !r.IssueDate
  )
    throw invalidSourceRecord;
  if (input.captures.captures.length !== 4) throw invalidSourceRecord;
  const { TotalFee, TotalPaidFee, TotalUnpaidFee } = data.fees
  if (
    ![TotalFee, TotalPaidFee, TotalUnpaidFee].every(Number.isFinite) ||
    TotalFee < 0 ||
    Math.round(TotalFee * 100) !== Math.round((TotalPaidFee + TotalUnpaidFee) * 100)
  )
    throw Error('Missing or conflicting permit fees')
  // EnerGov uses both the full assessor ParcelNo and the county-prefixed GISLINK.
  // Neither is a substitute for the other. Keep the identifier exactly as printed.
  const site = permitSite(r)
  const pin = String(r.MainParcelNumber || r.MainAddressInfo.ParcelNumber || '').trim()
  if (
    pin &&
    (!/^(?:\d{3}[A-Z]? (?:[A-Z] )?\d{5} [A-Z]?\d{3}|063\d{3}[A-Z ] [A-Z ] \d{5})$/.test(pin) ||
      (r.MainAddressInfo.ParcelNumber && r.MainAddressInfo.ParcelNumber.trim() !== pin))
  )
    throw invalidSourceRecord;
  const issued = localDay(r.IssueDate)
  const applied = localDay(r.ApplyDate)
  const closed = localDay(r.FinalizeDate)
  if ((applied && applied > issued) || (closed && closed < issued))
    throw Error('Conflicting permit dates')
  const contractors = new Map()
  let trade = false
  for (const row of contacts) {
    if (!/\bcontractor$/i.test(clean(row.ContactTypeName)) || !clean(row.GlobalEntityName)) continue
    if (/^(HVAC|Electrical|Plumbing|Mechanical) Contractor$/i.test(clean(row.ContactTypeName)))
      trade = true
    const key = row.GlobalEntityId
    const old = contractors.get(key)
    if (
      !key ||
      (old && ['FirstName', 'LastName', 'GlobalEntityName'].some((k) => upper(old[k]) !== upper(row[k])))
    )
      throw invalidSourceRecord;
    contractors.set(key, row)
  }
  const improvement = 'property_improvement'
  const inspections = []
  for (const x of data.inspections) {
    if (x.EntityNumber !== r.PermitNumber || upper(x.Address) !== upper(r.MainAddress))
      throw invalidSourceRecord;
    if (
      !x.InspectionId &&
      !x.InspectionNumber &&
      !x.ActualDate &&
      !x.RequestedDate &&
      !x.ScheduledStartDate
    )
      continue
    const v = { permit_number: r.PermitNumber }
    if (x.InspectionNumber) v.inspection_number = x.InspectionNumber
    if (x.RequestedDate) v.requested_date = localDay(x.RequestedDate)
    if (x.ScheduledStartDate) v.scheduled_date = localDay(x.ScheduledStartDate)
    if (x.ActualDate) {
      v.completed_date = localDay(x.ActualDate)
      const t = Date.parse(x.ActualDate)
      const offset = localOffset(t)
      v.completed_time = new Date(t - offset * 3600000).toISOString().slice(11, 23)
    }
    v.inspection_status = x.IsCancelledFlag
      ? 'Cancelled'
      : x.IsSuccessFlag
        ? 'Passed'
        : x.IsFailureFlag
          ? 'Failed'
          : {
              PASSED: 'Passed',
              FAILED: 'Failed',
              SCHEDULED: 'Scheduled',
              PENDING: 'Pending',
              CANCELLED: 'Cancelled',
            }[upper(x.InspectionStatus)] || null
    inspections.push({ v, final: /^FINAL BUILDING$/i.test(x.InspectionType) })
  }
  const finals = inspections
    .filter((x) => x.final && x.v.completed_date && x.v.inspection_status === 'Passed')
    .map((x) => x.v.completed_date)
    .sort()

  const status =
    {
      COMPLETE: 'Completed',
      COMPLETED: 'Completed',
      ISSUED: 'Permitted',
      'CERTIFICATE ISSUED': 'Permitted',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[upper(r.PermitStatus)] || null
  await emit(improvement, improvement, {
    permit_number: clean(r.PermitNumber),
    fee: TotalFee,
    ...(finals.length ? { final_inspection_date: finals.at(-1) } : {}),
    permit_issue_date: issued,
    ...(applied ? { application_received_date: applied } : {}),
    ...(closed ? { permit_close_date: closed } : {}),
    ...classification(r),
    improvement_status: status,
    contractor_type:
      trade && [...contractors.values()].some((x) => upper(x.ContactTypeName) === 'GENERAL CONTRACTOR')
        ? null
        : trade
          ? 'Specialist'
          : [...contractors.values()].some((x) => upper(x.ContactTypeName) === 'GENERAL CONTRACTOR')
            ? 'GeneralContractor'
            : null,
    completion_date: null,
  })
  await link('property_improvement_has_source_http_request', improvement, 'source_http_request_fees')
  if (contractors.size)
    await link(
      'property_improvement_has_source_http_request',
      improvement,
      'source_http_request_contacts',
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
    await emit('property', 'property', {
      parcel_identifier: pin,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    })
    await link('property_has_property_improvement', 'property', improvement)
  }
  await emit('file', 'file', {
    document_type: 'BuildingPermit',
    name: clean(r.PermitNumber) + ' ' + r.PermitType,
    original_url:
      'https://clarksvilletn-energovweb.tylerhost.net/apps/selfservice#/permit/' + r.PermitId,
  })
  await link('property_improvement_has_file', improvement, 'file')
  for (const [i, row] of [...contractors.values()].entries()) {
    const company = 'company_' + i
    await emit(
      'company',
      company,
      { name: clean(row.GlobalEntityName), sunbiz_document_number: null },
      'contacts',
    )
    await link('property_improvement_has_contractor', improvement, company)
    if ([row.FirstName, row.LastName].every((s) => /^[A-Za-z]+(?:[-'][A-Za-z]+)*$/.test(clean(s)))) {
      const person = 'person_' + i
      await emit(
        'person',
        person,
        {
          first_name: title(clean(row.FirstName)),
          last_name: title(clean(row.LastName)),
          middle_name: null,
          prefix_name: null,
          suffix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        'contacts',
      )
      await link('contractor_has_person', company, person)
    }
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
