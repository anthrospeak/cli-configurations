const root = 'https://energov.cityofmesquite.com/energov_prod/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  'Tyler-TenantUrl': 'home',
  'Tyler-Tenant-Culture': 'en-US',
}

// Mesquite serves two counties. Limit coverage to residential permits with
// the city's numeric K parcel code and matching service area. Preserve that
// identifier verbatim, including its prefix and zero padding.
function permitType(name) {
  if (!/\bResidential\b/i.test(name)) return null
  if (/^Plumbing.*Irrigation/i.test(name)) return 'LandscapeIrrigation'
  if (/^Plumbing/i.test(name)) return 'Plumbing'
  if (/^Electrical/i.test(name)) return 'Electrical'
  if (/^Mechanical/i.test(name)) return 'MechanicalHVAC'
  if (/^Building[- ]/i.test(name)) return 'ResidentialConstruction'
  return null
}
function inScope(name, pin, zip) {
  return !!permitType(name) && /^K(?!0{16}$)\d{16}$/.test(pin) && /^75126(?:-?\d{4})?$/.test(zip)
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
// EnerGov detail uses UTC. Mesquite observes US Central time.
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
function address(line, city, state = 'TX', zip = '', unit = '') {
  const placeholder =
    /\b(?:UNKNOWN|UNK|REDACTED|CONFIDENTIAL|WITHHELD|UNASSIGNED|UNDETERMINED|UNDEFINED|UNINCORPORATED|NOT AVAILABLE|PENDING|UNAVAILABLE|UNNAMED|UNADDRESSED|TBD|TBA|NO ADDRESS|NOT ASSIGNED|NONE|NULL|INVALID|VACANT|TEST|NA|N\/A)\b/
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
    !r.MainAddress ||
    a.AddressType !== 'Location' ||
    a.AddressProtected || a.IsDeleted || (a.Country && !/^(US|USA|UNITED STATES)$/.test(upper(a.Country))) ||
    a.GeneralDelivery ||
    a.POBox ||
    a.Station ||
    a.CompSite ||
    a.RuralRoute ||
    clean(a.AddressLine3) ||
    upper(a.State) !== 'TX' ||
    (a.County && !/^KAUFMAN( COUNTY)?$/.test(upper(a.County))) ||
    !clean(a.PostalCode) ||
    upper(a.City) !== 'MESQUITE' ||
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
  return { ...address(line, a.City, upper(a.State), a.PostalCode, unit), county_name: 'Kaufman' }
}
const title = s => s.toLowerCase().replace(/(^|[ '-])[a-z]/g, part => part.toUpperCase())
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
    ['contacts', 'entity/contacts/search/search'],
    ['inspections', 'entity/inspections/search/search'],
  ]) {
    const capture = input.captures.captures.find((c) =>
      name === 'permit' ? c.name.startsWith('permit-') : c.name === name)
    const request = capture?.request
    const payload = JSON.parse(await readCapture(capture.name))
    const key = request?.json?.EntityId
    if (
      request?.url !== root + route ||
      request.method !== 'POST' ||
      request.json.ModuleId !== 1 ||
      request.multiValueQueryString ||
      (['contacts','inspections'].includes(name)
        ? request.json.PageNumber !== 1 || request.json.PageSize !== 50 ||
          request.json.SortField !== '' || request.json.IsSortedInAscendingOrder !== true ||
          Object.keys(request.json).length !== 6
        : Object.keys(request.json).length !== 2) ||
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
    const doc = input.capture_documents?.[capture.name]
    if (!doc) throw Error('Missing embedded document')
    await link('source_http_request_has_source_document', source, doc)
  }
  const { permit: r, contacts } = data
  if (
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    r.Issued !== true ||
    !/^[A-Z]+\d+-\d+$/.test(r.PermitNumber || '') || !inScope(r.PermitType, r.MainParcelNumber, r.MainAddressInfo?.PostalCode) ||
    !r.IssueDate
  )
    throw invalidSourceRecord;
  if (input.captures.captures.length !== 3) throw invalidSourceRecord;
  const timestamp = Date.parse(r.IssueDate)
  const local = timestamp - localOffset(timestamp) * 3600000
  const key = 'permit-' + id + '-' + r.PermitNumber.toLowerCase() + '-' + local
  if (!input.captures.captures.some(c => c.name === key)) throw invalidSourceRecord;
  const site = permitSite(r)
  const pin = clean(r.MainParcelNumber || r.MainAddressInfo.ParcelNumber)
  if (pin && (!/^K\d{16}$/.test(pin) ||
      (r.MainAddressInfo.ParcelNumber && clean(r.MainAddressInfo.ParcelNumber) !== pin)))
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
    if (/^(HVAC|Electrical|Plumbing|Mechanical) Contractor$/i.test(clean(row.ContactTypeName)) ||
        (upper(row.ContactTypeName) === 'CONTRACTOR' && /^(?:Electrical|Mechanical|Plumbing)/i.test(r.PermitType) &&
         /\b(?:ELECTRIC|ELECTRICAL|PLUMBING|HVAC|AIR CONDITIONING)\b/.test(upper(row.GlobalEntityName))))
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
    if (x.EntityNumber !== r.PermitNumber || upper(x.Address) !== upper(r.MainAddress) ||
        (x.EntityType && x.EntityType !== r.PermitType) ||
        [x.IsCancelledFlag, x.IsSuccessFlag, x.IsFailureFlag].filter(Boolean).length > 1)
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
      FINALED: 'Completed',
      COMPLETE: 'Completed',
      COMPLETED: 'Completed',
      ISSUED: 'Permitted',
      'CERTIFICATE ISSUED': 'Permitted',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[upper(r.PermitStatus)] || null
  await emit(improvement, improvement, {
    permit_number: clean(r.PermitNumber),
    ...(finals.length ? { final_inspection_date: finals.at(-1) } : {}),
    permit_issue_date: issued,
    ...(applied ? { application_received_date: applied } : {}),
    ...(closed ? { permit_close_date: closed } : {}),
    improvement_type: /^Building/i.test(r.PermitType) && /\bROOFTOP SOLAR PANELS?\b/.test(upper(r.Description))
      ? 'Solar' : permitType(r.PermitType),
    improvement_action: /NEW RESIDENTIAL BUILDING/i.test(r.PermitType) ? 'New' : /\bREPLAC(?:E|ING|EMENT|MENT)\b/.test(upper(r.Description)) ? 'Replacement' :
      /\bREPAIR\b/.test(upper(r.Description)) ? 'Repair' :
      /\bREMOVE\b.*\bINSTALL\b/.test(upper(r.Description)) ? 'Replacement' :
      /\b(?:RELOCAT(?:E|ION)|CHANGE .+ LOCATION|ALTERATION)\b/.test(upper(r.Description)) ? 'Alteration' :
      /\bNEW\b/.test(upper(r.WorkClassName)) || /^INSTALLATION OF /.test(upper(r.Description)) ? 'New' : null,
    improvement_status: status,
    contractor_type:
      trade && contractors.size > 1
        ? null
        : trade
          ? 'Specialist'
          : [...contractors.values()].some((x) => upper(x.ContactTypeName) === 'GENERAL CONTRACTOR')
            ? 'GeneralContractor'
            : null,
    completion_date: null,
  })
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
      'https://energov.cityofmesquite.com/energov_prod/selfservice#/permit/' + r.PermitId,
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
    if ([row.FirstName, row.LastName].every((s) => /^[A-Za-z]+(?:[ '-][A-Za-z]+)*$/.test(clean(s)))) {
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
