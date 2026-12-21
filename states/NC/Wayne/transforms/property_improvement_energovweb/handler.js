const root = 'https://energovweb.waynegov.com/energov_prod/selfservice/api/energov/'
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
// EnerGov detail uses UTC. Wayne County observes US Eastern time.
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
  const hours = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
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
function address(line, city, state = 'NC', zip = '', unit = '') {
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
  // Some new sites place a parenthetical subdivision/lot note before the suffix.
  const subdivision = /^\([A-Z0-9 '.-]+ - LOT [0-9]+[A-Z]?\)$/.test(upper(a?.AddressLine2)) &&
    /^[1-9]\d* [A-Z][A-Z '.-]*$/.test(upper(a?.AddressLine1)) && !clean(a?.PreDirection) && clean(a?.StreetType)

  if (
    !a ||
    !r.MainAddress ||
    a.AddressType !== 'Location' ||
    a.AddressProtected ||
    a.GeneralDelivery ||
    a.POBox ||
    a.Station ||
    a.CompSite ||
    a.RuralRoute ||
    clean(a.AddressLine3) ||
    upper(a.State) !== 'NC' ||
    (a.County && !/^WAYNE( COUNTY)?$/.test(upper(a.County))) ||
    !clean(a.PostalCode) ||
    // Some public records put the complete street in AddressLine1.
    (!subdivision && (clean(a.AddressLine2)
      ? !/^[1-9]\d*[A-Z]?$/i.test(clean(a.AddressLine1))
      : !/^[1-9]\d*[A-Z]? .+/i.test(clean(a.AddressLine1)) ||
        clean(a.PreDirection) ||
        clean(a.PostDirection) ||
        clean(a.StreetType))) ||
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
  const street = subdivision ? [a.AddressLine1,a.StreetType,a.PostDirection].map(clean).filter(Boolean).join(" ") : line
  return { ...address(street, a.City, upper(a.State), a.PostalCode, unit), county_name: 'Wayne' }
}
function classification(r) {
  const type = upper(r.PermitType),
    desc = upper(r.Description),
    work = upper(r.WorkClassName)
  const mappings = [
    [/DEMOLITION/, 'Demolition'],
    [/GAS LINE|GAS PIPING/, 'GasInstallation'],
    [/ELECTRICAL/, 'Electrical'],
    [/MECHANICAL|HVAC/, 'MechanicalHVAC'],
    [/PLUMBING/, 'Plumbing'],
    [/FIRE ALARM|FIRE SYSTEM|SPRINKLER|FIRE SUPPRESSION/, 'FireProtectionSystem'],
    [/ROOFING/, 'Roofing'],
    [/POOL|SPA INSTALL/, 'PoolSpaInstallation'],
    [/FENC(E|ING)/, 'Fencing'],
    [/LAND DISTURBANCE/, 'SiteDevelopment'],
    [/SOLAR/, 'Solar'],
    [/RESIDENTIAL|SINGLE FAMILY/, 'ResidentialConstruction'],
    [/COMMERCIAL/, 'CommercialConstruction'],
    [/BUILDING|RETAINING WALL|SIGN PERMIT/, 'GeneralBuilding'],
  ]
  const improvement_type = mappings.find(([pattern]) => pattern.test(type))?.[1]
  if (!improvement_type) throw Error('Unsupported Wayne County permit type')
  const improvement_action =
    improvement_type === 'Demolition'
      ? 'Remove'
      : /NEW CONSTRUCTION/.test(type) ||
          /^(?:IN - )?\.?NEW$/.test(work) || work === 'NEW CONSTRUCTION' ||
          (/NEW DWELLING/.test(work) && !/REPLACEMENT/.test(desc)) ||
          /INSTALL (?:ONE \(1\) |A )?NEW\b/.test(desc)
        ? 'New'
        : /CHANGED OUT|RES CHANGE|CHANGE OUT|CHANGING OUT|\b(REPLACE|REPLACING|REPLACEMENT)\b/.test(type + ' ' + desc)
          ? 'Replacement'
          : /\bREPAIR\b/.test(type + ' ' + desc)
            ? 'Repair'
            : /\bADDITION\b/.test(work)
              ? 'Addition'
              : /\b(RENOVATION|RENOVATIONS|REMODEL|ALTERATION)\b/.test(type + ' ' + desc)
                ? 'Alteration'
                : null
  return { improvement_type, improvement_action }
}
const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
function hasInspection(row) {
  return Boolean(
    row.InspectionId ||
      row.InspectionNumber ||
      row.RequestedDate ||
      row.ScheduledStartDate ||
      row.ActualDate,
  )
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, name, value, source = 'permit') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }
  const data = {}
  const capture = input.captures.captures.find((c) => c.name.startsWith('permit-'))
  if (!capture) throw invalidSourceRecord;
  let id
  for (const [name, route] of [
    ['permit', 'permits/permitdetail'],
    ['fees', 'entity/fees/search/summary'],
    ['contacts', 'entity/contacts/search/search'],
    ['inspections', 'entity/inspections/search/search'],
  ]) {
    const label = name === 'permit' ? capture.name : name
    const request = input.captures.captures.find((c) => c.name === label)?.request
    const payload = JSON.parse(await readCapture(label))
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
        // EnerGov includes empty workflow options alongside inspection records.
        (name === 'contacts' ? data[name].length : data[name].filter(hasInspection).length) !==
          (payload.TotalFound ?? 0) ||
        data[name].some((row) => row.ModuleId !== 1 || row.EntityId?.toLowerCase() !== id.toLowerCase()))
    )
      throw Error('Incomplete or conflicting ' + name)
    // CLI 2.7 omits public tenant routing headers from the manifest. Replay requires them.
    const source = 'source_http_request_' + name
    await writeJson(source, { ...request, headers: { ...request.headers, ...tenant } })
    const doc = input.capture_documents?.[label]
    if (!doc) throw Error('Missing embedded response')
    await link('source_http_request_has_source_document', source, doc)
  }
  const { permit: r, contacts, inspections } = data
  if (
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    !r.Issued ||
    !/^[-_A-Z0-9.]+$/i.test(r.PermitNumber || '') ||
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
  const issued = localDay(r.IssueDate)
  const tick = Date.parse(r.IssueDate)
  const local = tick - localOffset(tick) * 3600000
  if (
    capture.name !==
    'permit-' +
      id.toLowerCase() +
      '-' +
      r.PermitNumber.trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-') +
      '-' +
      local
  )
    throw invalidSourceRecord;
  const site = permitSite(r)
  const pin = clean(r.MainParcelNumber || r.MainAddressInfo.ParcelNumber)
  if (
    pin &&
    (!/^(?!0+$)\d{10}$/.test(pin) ||
      (r.MainAddressInfo.ParcelNumber && clean(r.MainAddressInfo.ParcelNumber) !== pin))
  )
    throw invalidSourceRecord;
  const applied = localDay(r.ApplyDate),
    closed = localDay(r.FinalizeDate)
  if ((applied && applied > issued) || (closed && closed < issued))
    throw Error('Inconsistent permit dates')
  const contractors = new Map()
  let trade = false
  for (const row of contacts) {
    if (!/\b(?:sub)?contractor$/i.test(clean(row.ContactTypeName)) || !clean(row.GlobalEntityName)) continue
    if (
      /^(Roofing|A\/C|HVAC|Electrical|Plumbing|Mechanical) Contractor$/i.test(clean(row.ContactTypeName))
    )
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
  // Owner/Builder is an explicit role. An applicant alone is never a contractor.
  const owners = new Set(
    contacts.filter((x) => upper(x.ContactTypeName) === 'PROPERTY OWNER').map((c) => c.GlobalEntityId),
  )
  const ownerBuilder = contacts.some(
    (x) =>
      upper(x.ContactTypeName) === 'OWNER/BUILDER' ||
      (upper(x.ContactTypeName) === 'CONTRACTOR' && x.GlobalEntityId && owners.has(x.GlobalEntityId)),
  )
  const privateInspector = contacts.some(
    (x) => upper(x.ContactTypeName) === 'PRIVATE PROVIDER INSPECTOR' && clean(x.GlobalEntityName),
  )
  const improvement = 'property_improvement'
  const status =
    {
      ACTIVE: 'Permitted', COMPLETE: 'Completed',
      COMPLETED: 'Completed',
      ISSUED: 'Permitted',
      'CERTIFICATE ISSUED': 'Permitted',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[upper(r.PermitStatus)] || null
  await emit(improvement, improvement, {
    permit_number: r.PermitNumber,
    fee: Math.round(TotalFee * 100) / 100,
    is_owner_builder: ownerBuilder ? true : undefined,
    private_provider_inspections: privateInspector ? true : undefined,
    permit_issue_date: issued,
    ...(applied && applied <= issued ? { application_received_date: applied } : {}),
    ...(closed && closed >= issued ? { permit_close_date: closed } : {}),
    ...classification(r),
    improvement_status: status,
    contractor_type: ownerBuilder ? 'DIY' : trade ? 'Specialist' : null,
    completion_date: null,
  })
  await link('property_improvement_has_source_http_request', improvement, 'source_http_request_fees')
  if (trade || privateInspector || ownerBuilder)
    await link(
      'property_improvement_has_source_http_request',
      improvement,
      'source_http_request_contacts',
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
    name: r.PermitNumber + ' ' + r.PermitType,
    original_url:
      'https://energovweb.waynegov.com/energov_prod/selfservice#/permit/' + r.PermitId,
  })
  await link('property_improvement_has_file', improvement, 'file')
  for (const [i, row] of [...contractors.values()].entries()) {
    if (
      owners.has(row.GlobalEntityId) ||
      !/\b(?:RENOVATION|CONSTRUCTION|COMPANY|INC|LLC|ELECTRIC|PLUMBING|BUILDERS|ROOFING|HVAC|CORP)\b/i.test(
        row.GlobalEntityName,
      )
    )
      continue
    const company = 'company_' + i
    await emit(
      'company',
      company,
      { name: clean(row.GlobalEntityName).replace(/^#\*?/, ''), sunbiz_document_number: null },
      'contacts',
    )
    await link('property_improvement_has_contractor', improvement, company)
    const last = clean(row.LastName).match(/^([A-Za-z]+(?:[-'][A-Za-z]+)*)(?: (Jr|Sr|II|III|IV)\.?)?$/i)
    if (last && [row.FirstName].every((s) => /^[A-Za-z]+(?:[-'][A-Za-z]+)*$/.test(clean(s)))) {
      const person = 'person_' + i
      await emit(
        'person',
        person,
        {
          first_name: title(clean(row.FirstName)),
          last_name: title(last[1]),
          middle_name: null,
          prefix_name: null,
          suffix_name: last[2] ? (/^[JS]/i.test(last[2]) ? title(last[2]) + '.' : upper(last[2])) : null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        'contacts',
      )
      await link('contractor_has_person', company, person)
    }
  }
  for (const [i, row] of inspections.entries()) {
    if (row.EntityNumber !== r.PermitNumber || upper(row.Address) !== upper(r.MainAddress))
      throw invalidSourceRecord;
    // Empty workflow steps are inspection options, not inspection records.
    if (!hasInspection(row)) continue
    const name = 'inspection_' + i
    const item = { permit_number: r.PermitNumber }
    if (row.InspectionNumber) item.inspection_number = row.InspectionNumber
    if (row.RequestedDate) item.requested_date = localDay(row.RequestedDate)
    if (row.ScheduledStartDate) item.scheduled_date = localDay(row.ScheduledStartDate)
    if (row.ActualDate && row.IsCompletedFlag) item.completed_date = localDay(row.ActualDate)
    if (
      ['Passed', 'Failed', 'Scheduled', 'Cancelled', 'Pending', 'In Progress'].includes(
        row.InspectionStatus,
      )
    )
      item.inspection_status = row.InspectionStatus
    if (Object.keys(item).length === 1) throw Error('Unsupported inspection')
    await emit('inspection', name, item, 'inspections')
    await link('property_improvement_has_inspection', improvement, name)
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
