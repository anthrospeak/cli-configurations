const root = 'https://cityofgallatintn-energovweb.tylerhost.net/apps/selfservice/api/energov/'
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
// EnerGov detail uses UTC. Gallatin observes US Central time.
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
    !r.MainAddress ||
    a.AddressType !== 'Location' ||
    a.AddressProtected ||
    a.GeneralDelivery ||
    a.POBox ||
    a.Station ||
    a.CompSite ||
    a.RuralRoute ||
    clean(a.AddressLine3) ||
    upper(a.State) !== 'TN' ||
    (a.County && !/^SUMNER( COUNTY)?$/.test(upper(a.County))) ||
    !clean(a.PostalCode) ||
    (!clean(a.County) && upper(a.City) !== 'GALLATIN') ||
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
  return { ...address(line, a.City, upper(a.State), a.PostalCode, unit), county_name: 'Sumner' }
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
  if (!improvement_type) throw Error('Unsupported Gallatin permit type')
  const improvement_action =
    improvement_type === 'Demolition'
      ? 'Remove'
      : /NEW CONSTRUCTION/.test(type) ||
          work === 'NEW CONSTRUCTION' ||
          /INSTALL (?:ONE \(1\) |A )?NEW\b/.test(desc)
        ? 'New'
        : /CHANGE OUT|CHANGING OUT|\b(REPLACE|REPLACING|REPLACEMENT)\b/.test(type + ' ' + desc)
          ? 'Replacement'
          : /\bREPAIR\b/.test(type + ' ' + desc)
            ? 'Repair'
            : /\bADDITION\b/.test(work)
              ? 'Addition'
              : /\b(REMODEL|ALTERATION)\b/.test(type + ' ' + desc)
                ? 'Alteration'
                : null
  return { improvement_type, improvement_action }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [capture] = input.captures.captures
  const request = capture?.request,
    id = request?.json?.EntityId
  if (
    input.captures.captures.length !== 1 ||
    request?.url !== root + 'permits/permitdetail' ||
    request.method !== 'POST' ||
    request.json?.ModuleId !== 1 ||
    !guid.test(id) ||
    !input.capture_documents?.[capture.name]
  )
    throw invalidSourceRecord;
  const payload = JSON.parse(await readCapture(capture.name))
  const r = payload.Result
  if (
    !payload.Success ||
    r?.PermitId?.toLowerCase() !== id.toLowerCase() ||
    !r.Issued ||
    !r.IssueDate ||
    !/^[-A-Z0-9.]+ *$/i.test(r.PermitNumber || '') ||
    /Miscellaneous Applications|Code Violation|Certificate of Occupancy|License|Registration|Appeal|Administrative|Zoning Verification/i.test(
      r.PermitType,
    )
  )
    throw invalidSourceRecord;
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
    (!/^\d{3}[A-Z]? (?:[A-Z] )?\d{3}\.\d{2} \d{3}$/.test(pin) ||
      (r.MainAddressInfo.ParcelNumber && clean(r.MainAddressInfo.ParcelNumber) !== pin))
  )
    throw invalidSourceRecord;
  const applied = localDay(r.ApplyDate),
    closed = localDay(r.FinalizeDate)
  if ((applied && applied > issued) || (closed && closed < issued))
    throw Error('Inconsistent permit dates')
  const status =
    {
      COMPLETE: 'Completed',
      COMPLETED: 'Completed',
      ISSUED: 'Permitted',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
      'IN PROGRESS': 'InProgress',
    }[upper(r.PermitStatus)] || null
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  // Restore public tenant routing headers omitted by Elephant from the source manifest.
  await writeJson('source_http_request', { ...request, headers: { ...request.headers, ...tenant } })
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[capture.name],
  )
  const improvement = 'property_improvement'
  await emit(improvement, {
    permit_number: clean(r.PermitNumber),
    permit_issue_date: issued,
    ...(applied ? { application_received_date: applied } : {}),
    ...(closed ? { permit_close_date: closed } : {}),
    ...classification(r),
    improvement_status: status,
    contractor_type: null,
    completion_date: null,
  })
  await emit('normalized_address', site)
  await link('property_improvement_has_address', improvement, 'normalized_address')
  if (pin) {
    await emit('parcel', { parcel_identifier: pin })
    await link('parcel_has_property_improvement', 'parcel', improvement)
    await emit('property', {
      parcel_identifier: pin,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    })
    await link('property_has_property_improvement', 'property', improvement)
  }
  await emit('file', {
    document_type: 'BuildingPermit',
    name: clean(r.PermitNumber) + ' ' + r.PermitType,
    original_url:
      'https://cityofgallatintn-energovweb.tylerhost.net/apps/selfservice#/permit/' + r.PermitId,
  })
  await link('property_improvement_has_file', improvement, 'file')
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
