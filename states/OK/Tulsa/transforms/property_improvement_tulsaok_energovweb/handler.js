// Tulsa assigns 14-digit parcel numbers. The city also extends into other counties.
const tulsaParcel = (value) => typeof value === 'string' && /^(?!0{14}$)\d{14}$/.test(value)
const permitType = (value) =>
  /^(?:Building(?:\b|:)|Demolition|Electrical|Plumbing|Mechanical|Fire (?:Alarm|Suppression|Sprinkler)|Roofing|Fence|Swimming Pool|Solar)/i.test(
    value,
  ) &&
  !/Certificate|Registration|Appeal|License|Administrative|Verification|Occupancy|Inspection Only/i.test(
    value,
  )
const root = 'https://tulsaok-energovweb.tylerhost.net/apps/selfservice/api/energov/'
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
// EnerGov detail uses UTC. Tulsa observes US Central time.
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  const y = +value.slice(0, 4)
  if (
    !Number.isFinite(t) ||
    !/Z$/.test(value) ||
    new Date(t).toISOString().slice(0, 19) !== value.slice(0, 19) ||
    y < 2007
  )
    throw invalidSourceRecord;
  return new Date(t - localOffset(t) * 3600000).toISOString().slice(0, 10)
}
function localOffset(t) {
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) => Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 8) && t < sunday(10, 1, 7) ? 5 : 6
  return hours
}
function permitSite(r) {
  const a = r.MainAddressInfo
  if (
    !a ||
    a.AddressType !== 'Site Address' ||
    a.AddressProtected ||
    a.GeneralDelivery ||
    a.POBox ||
    a.CompSite ||
    a.RuralRoute ||
    (clean(a.AddressLine3) && upper(a.AddressLine3) !== upper(a.City)) ||
    upper(a.State) !== 'OK' ||
    (a.County && !/^TULSA( COUNTY)?$/.test(upper(a.County)))
  )
    throw invalidSourceRecord;
  const number = upper(a.AddressLine1),
    name = upper(a.AddressLine2),
    city = upper(a.City),
    unit = upper(a.UnitOrSuite)
  const line = [number, a.PreDirection, name, a.StreetType, a.PostDirection]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const label = [line, a.AddressLine3, unit ? 'Unit/Suite: ' + unit : '', city, a.State, a.PostalCode]
    .filter(Boolean)
    .join(' ')
  if (upper(r.MainAddress.replace(/,/g, '')) !== upper(label)) throw Error('Conflicting permit address')
  const suffix = {
    AVE: 'Ave',
    AV: 'Ave',
    ST: 'St',
    PL: 'Pl',
    BLVD: 'Blvd',
    RD: 'Rd',
    CT: 'Ct',
    DR: 'Dr',
    LN: 'Ln',
    CIR: 'Cir',
    WAY: 'Way',
    PKWY: 'Pkwy',
    TER: 'Ter',
    TRL: 'Trl',
    HWY: 'Hwy',
    SQ: 'Sq',
    PLZ: 'Plz',
    EXPY: 'Expy',
  }[upper(a.StreetType)]
  const zip = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(a.PostalCode))
  const directions = [upper(a.PreDirection), upper(a.PostDirection)]
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !zip ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNIT|APT|SUITE|STE|BLDG|LOT|BOX|AND)\b/.test(name) ||
    directions.some((x) => x && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(x)) ||
    (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit)) ||
    /\b(?:UNKNOWN|UNK|PENDING|NONE|NULL|UNASSIGNED|TBD|TBA|UNAVAILABLE|VACANT|NO ADDRESS|INVALID|TEST|NA|UNNAMED|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|NO STREET|UNDETERMINED|UNDEFINED|UNADDRESSED)\b/.test(
      upper(label),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: directions[0] || null,
    street_post_directional_text: directions[1] || null,
    street_suffix_type: suffix,
    unit_identifier: unit || null,
    city_name: city,
    state_code: 'OK',
    county_name: 'Tulsa',
    country_code: 'US',
    route_number: null,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  }
}
function classification(r) {
  const type = upper(r.PermitType),
    work = upper(r.WorkClassName)
  const improvement_type = /^DEMOLITION/.test(type)
    ? 'Demolition'
    : /^ELECTRICAL/.test(type)
      ? 'Electrical'
      : /^PLUMBING/.test(type)
        ? 'Plumbing'
        : /^MECHANICAL/.test(type)
          ? 'MechanicalHVAC'
          : /^FIRE /.test(type)
            ? 'FireProtectionSystem'
            : /^ROOFING/.test(type)
              ? 'Roofing'
              : /^FENCE/.test(type)
                ? 'Fencing'
                : /^SWIMMING POOL/.test(type)
                  ? 'PoolSpaInstallation'
                  : /^SOLAR/.test(type)
                    ? 'Solar'
                    : /ADDITION/.test(type)
                      ? 'BuildingAddition'
                      : /COMMERCIAL/.test(type)
                        ? 'CommercialConstruction'
                        : /RESIDENTIAL/.test(type)
                          ? 'ResidentialConstruction'
                          : 'GeneralBuilding'
  const action = work + ' ' + type
  const improvement_action = /^DEMOLITION/.test(type)
    ? 'Remove'
    : /REPAIR/.test(action)
      ? 'Repair'
      : /REPLACE/.test(action) ||
          (/SERVICE CHANGE/.test(action) && /\bREPLACEMENT\b/.test(upper(r.Description)))
        ? 'Replacement'
        : /ADDITION/.test(action)
          ? 'Addition'
          : /ALTERATION|SERVICE CHANGE|REMODEL/.test(action)
            ? 'Alteration'
            : /NEW CONSTRUCTION|NEW SINGLE FAMILY/.test(action)
              ? 'New'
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
    ['inspections', 'entity/inspections/search/search'],
  ]) {
    const request = input.captures.captures.find((c) => c.name === name)?.request
    const payload = JSON.parse(await readCapture(name))
    const key = request?.json?.EntityId
    if (
      request?.url !== root + route ||
      request.method !== 'POST' ||
      request.json.ModuleId !== 1 ||
      (name === 'inspections' && (request.json.PageNumber !== 1 || request.json.PageSize !== 50)) ||
      Object.keys(request.multiValueQueryString || {}).length ||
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
      name === 'inspections' &&
      (!Array.isArray(data[name]) ||
        data[name].filter((x) => x.InspectionId).length !== (payload.TotalFound ?? 0) ||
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
  const { permit: r } = data
  if (
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    r.Issued !== true ||
    !/^[-A-Z0-9.]+ *$/i.test(r.PermitNumber || '') ||
    !r.IssueDate
  )
    throw invalidSourceRecord;
  if (input.captures.captures.length !== 2) throw invalidSourceRecord;
  const site = permitSite(r),
    pin = r.MainParcelNumber
  if (
    !tulsaParcel(pin) ||
    !permitType(r.PermitType) ||
    (r.MainAddressInfo.ParcelNumber && r.MainAddressInfo.ParcelNumber !== pin)
  )
    throw invalidSourceRecord;
  const issued = localDay(r.IssueDate)
  const applied = localDay(r.ApplyDate)
  const closed = localDay(r.FinalizeDate)
  if ((applied && applied > issued) || (closed && closed < issued))
    throw Error('Conflicting permit dates')
  const improvement = 'property_improvement'
  const inspections = []
  const seen = new Set()
  for (const x of data.inspections) {
    if (x.InspectionId && seen.has(x.InspectionId)) throw Error('Duplicate inspection')
    if (x.InspectionId) seen.add(x.InspectionId)
    if ([x.IsCancelledFlag, x.IsSuccessFlag, x.IsFailureFlag].filter(Boolean).length > 1)
      throw Error('Conflicting inspection flags')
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
    inspections.push({
      v,
      final:
        /^(?:FINAL (?:BUILDING|ELECTRICAL|MECHANICAL|PLUMBING|DEMOLITION)|(?:BUILDING|ELECTRICAL|MECHANICAL|PLUMBING|DEMOLITION) FINAL)$/i.test(
          clean(x.InspectionType),
        ),
    })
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

    ...(finals.length ? { final_inspection_date: finals.at(-1) } : {}),
    permit_issue_date: issued,
    ...(applied ? { application_received_date: applied } : {}),
    ...(closed ? { permit_close_date: closed } : {}),
    ...classification(r),
    improvement_status: status,
    contractor_type: null,
    completion_date: null,
  })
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
    original_url: 'https://tulsaok-energovweb.tylerhost.net/apps/selfservice#/permit/' + r.PermitId,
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
