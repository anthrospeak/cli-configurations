const root =
  'https://energov.richmondgov.com/energov_prod/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  tenantName: 'EnerGov_Prod',
  'Tyler-TenantUrl': 'Home',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
const title = (s) =>
  s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (v) => v.toUpperCase())
// EnerGov detail uses UTC. Richmond observes US Eastern time.
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  const y = +value.slice(0, 4)
  if (
    !Number.isFinite(t) ||
    !/Z$/.test(value) ||
    y < 2007 ||
    new Date(t).toISOString().slice(0, 19) !== value.slice(0, 19)
  )
    throw invalidSourceRecord;
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  return new Date(t - hours * 3600000).toISOString().slice(0, 10)
}
// Richmond's site key combines a seven-digit address ID and the city PIN.
function parcel(r) {
  const full = clean(r.MainParcelNumber)
  const match = /^(?:\d{7}_)?([CEWNS](?!0{10}$)\d{10})$/.exec(full)
  const other = clean(r.MainAddressInfo?.ParcelNumber)
  if (!match || (other && other !== full && other !== match[1]))
    throw Error('Missing or conflicting site PIN')
  return match[1]
}

function isWork(number) {
  return /^(?:BLD[CR]|DEMO|ELE[CR]|FIR[CR]|GAS[CR]|MEC[CR]|PLB[CR]|SIGN|WS[CR])-\d+-\d{4}$/.test(
    number,
  )
}
function address(r) {
  const a = r.MainAddressInfo
  const norm = (s) => upper(s).replace(/,/g, '').replace(/\s+/g, ' ')
  // The first line can include an exact copy of the structured road.
  const first = upper(a?.AddressLine1).split(' ')
  const number = first.shift()
  const unit = upper(a?.UnitOrSuite).replace(
    /^(?:APT |UNIT |SUITE |STE |# ?)/,
    '',
  )
  if (upper(a?.UnitOrSuite) && !unit) throw invalidSourceRecord;
  const road = [
    a?.PreDirection,
    a?.AddressLine2,
    a?.StreetType,
    a?.PostDirection,
  ]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  if (
    !a ||
    (first.length && first.join(' ') !== road) ||
    /^9{5,}$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(upper(a.AddressLine2)) ||
    !/^[A-Z]{2,6}$/.test(upper(a.StreetType)) ||
    /^(0+|NA|UNKNOWN|NULL|TBD|NONE)$/.test(unit) ||
    /\b(?:PO BOX|P O BOX|NO STREET|NO NAME|VARIOUS|NOT AVAILABLE|TEST|REDACTED|NA|MULTIPLE)\b/.test(
      road,
    ) ||
    /^(?:N A|TBA|NIL|UNK|UNKNOWN|TBD|UNASSIGNED|MISSING|NOT APPLICABLE|UNAVAILABLE|NONE|NULL|X+|0+|APT|UNIT|STE|SUITE)$/.test(
      unit,
    ) ||
    /\b(?:UNADDRESSED|MISSING|UNNAMED|UNDEFINED|NO SITUS|UNLOCATED|TBA|N A|PENDING|NOT ASSIGNED|NOT PROVIDED|N A|X+)\b/.test(
      road,
    ) ||
    a.AddressProtected ||
    (clean(a.Country) && !/^US(A)?$/.test(upper(a.Country))) ||
    upper(a.AddressType) !== 'SITE ADDRESS' ||
    clean(a.POBox) ||
    clean(a.RuralRoute) ||
    clean(a.AddressLine3) ||
    !/^([1-9]\d*[A-Z]?)$/.test(number) ||
    !/[A-Z]/.test(upper(a.AddressLine2)) ||
    !/^[A-Z][A-Z .'-]*$/.test(upper(a.City)) ||
    /\b(?:APT|UNIT|SUITE|STE)\b|#/.test(upper(a.AddressLine2)) ||
    !/^(?:N|S|E|W|NE|NW|SE|SW)?$/.test(upper(a.PreDirection)) ||
    !/^(?:N|S|E|W|NE|NW|SE|SW)?$/.test(upper(a.PostDirection)) ||
    (clean(a.UnitOrSuite) && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    (clean(a.County) && !/^RICHMOND(?: CITY)?$/.test(upper(a.County))) ||
    !/^([A-Z]{1,3})-[1-9]$/.test(clean(r.DistrictName)) ||
    a.GeneralDelivery ||
    /\b(?:UNK|NULL|NONE|UNKNOWN|TBD|UNINCORPORATED|UNASSIGNED)\b/.test(
      upper(a.City),
    ) ||
    upper(a.State) !== 'VA' ||
    upper(a.City) !== 'RICHMOND' ||
    !/^23(?:173|2(?:19|2[0-7]|30|31|34|35))(?:-\d{4})?$/.test(
      clean(a.PostalCode),
    ) ||
    /\b(UNK|UNKNOWN|VACANT|UNASSIGNED|NONE|NULL|N\/A|UNNAMED|TBD|NO ADDRESS|NOT ASSIGNED|UNAVAILABLE)\b/.test(
      upper(r.MainAddress),
    )
  )
    throw invalidSourceRecord;
  const line = [
    a.AddressLine1,
    a.PreDirection,
    a.AddressLine2,
    a.StreetType,
    a.PostDirection,
    a.UnitOrSuite,
    a.City,
    a.State,
    a.PostalCode,
  ].join(' ')
  if (norm(r.MainAddress).replace(' UNIT/SUITE: ', ' ') !== norm(line))
    throw invalidSourceRecord;
  const [postal_code, plus] = clean(a.PostalCode).split('-')
  return {
    street_number: number,
    street_name: upper(a.AddressLine2),
    street_suffix_type:
      {
        ROAD: 'Rd',
        STREET: 'St',
        DRIVE: 'Dr',
        LANE: 'Ln',
        AVENUE: 'Ave',
        COURT: 'Ct',
        CIRCLE: 'Cir',
        BOULEVARD: 'Blvd',
        HIGHWAY: 'Hwy',
        PLACE: 'Pl',
        TERRACE: 'Ter',
        PARKWAY: 'Pkwy',
        TURNPIKE: 'Tpke',
        TRAIL: 'Trl',
      }[upper(a.StreetType)] || title(clean(a.StreetType)),
    street_pre_directional_text: upper(a.PreDirection) || null,
    street_post_directional_text: upper(a.PostDirection) || null,
    city_name: upper(a.City),
    state_code: 'VA',
    postal_code,
    plus_four_postal_code: plus || null,
    unit_identifier: unit || null,
    route_number: null,
    county_name: 'Richmond city',
    country_code: 'US',
  }
}

function classification(r) {
  const type = upper(r.PermitType),
    work = upper(r.WorkClassName),
    desc = upper(r.Description)
  const improvement_type = /^REPLACE .*SEWER LINES\b/.test(desc)
    ? 'Plumbing'
    : /\bSOLAR (?:PV|PANEL|ENERGY|ARRAY|SYSTEM)/.test(desc)
      ? 'Solar'
      : [
          [/BLDG PRMT \(RESIDENTIAL\).*ADDITION/, 'BuildingAddition'],
          [/BLDG PRMT \(RESIDENTIAL\)/, 'ResidentialConstruction'],
          [/BLDG PRMT \(COMMERCIAL\)/, 'CommercialConstruction'],
          [/WATER.*SEWER|SEWER.*WATER/, 'UtilitiesConnection'],
          [/FENCE/, 'Fencing'],
          [/DEMOLITION/, 'Demolition'],

          [/ELEC(?:TRIC| PRMT)/, 'Electrical'],
          [/^GAS/, 'GasInstallation'],
          [/FIRE/, 'FireProtectionSystem'],
          [/^BUILDING.*ADDITION/, 'BuildingAddition'],
          [/^BUILDING \(R\)/, 'ResidentialConstruction'],
          [/^BUILDING \(C\)/, 'CommercialConstruction'],
          [/HVAC|MECHANICAL/, 'MechanicalHVAC'],
          [/PLUMBING/, 'Plumbing'],
          [/POOL/, 'PoolSpaInstallation'],
          [/ROOF/, 'Roofing'],
          [/DRIVEWAY/, 'DrivewayPermit'],
          [/RIGHT.OF.WAY/, 'RightOfWayPermit'],
          [/SOLAR/, 'Solar'],
          [/ACCESSORY STRUCTURE/, 'GeneralBuilding'],
          [/RESIDENTIAL.*(?:BUILDING|CONSTRUCTION)/, 'ResidentialConstruction'],
          [/COMMERCIAL.*(?:BUILDING|CONSTRUCTION)/, 'CommercialConstruction'],
        ].find(([pattern]) => pattern.test(type))?.[1] || null
  const improvement_action =
    improvement_type === 'Demolition'
      ? 'Remove'
      : /^(?:REPLACEMENT|REPLACE|REBUILD)\b/.test(desc)
        ? 'Replacement'
        : /\bREPAIR\b/.test(work)
          ? 'Repair'
          : /\b(?:ALTER|REMODEL|ALTERATION|RENOVATION)\b/.test(work)
            ? 'Alteration'
            : /\bADDITION\b/.test(work)
              ? 'Addition'
              : /\bNEW CONSTRUCTION\b/.test(type) ||
                  /^NEW\b/.test(work) ||
                  /^INSTALLING (?:INGROUND|IN-GROUND) POOL\b/.test(desc)
                ? 'New'
                : null
  return { improvement_type, improvement_action }
}
function hasInspection(row) {
  return Boolean(
    row.InspectionId ||
      row.InspectionNumber ||
      row.RequestedDate ||
      row.ScheduledStartDate ||
      row.ActualDate,
  )
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const capture = input.captures.captures.find((c) =>
      c.name.startsWith('permit-'),
    ),
    req = capture?.request
  const id = req?.json?.EntityId
  if (
    input.captures.captures.length !== 2 ||
    !guid.test(id) ||
    req.method !== 'POST' ||
    req.url !== root + 'permits/permitdetail' ||
    req.json.ModuleId !== 1 ||
    Object.keys(req.json).length !== 2
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture(capture.name)),
    r = data.Result
  if (
    !data.Success ||
    r?.Issued !== true ||
    !isWork(r.PermitNumber) ||
    r.IsLoggedIn !== false ||
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    !/^[A-Z0-9]+(?: *- *[A-Z0-9.]+)+$/i.test(r.PermitNumber || '') ||
    !r.PermitType ||
    /certificate|^notice\b|^sign-off|^zoning verification/i.test(r.PermitType)
  )
    throw invalidSourceRecord;
  if (
    capture.type !== 'json' ||
    capture.path !== 'captures/' + capture.name + '.json' ||
    input.captures.request_identifier != null ||
    (input.parcel?.parcel_identifier != null &&
      input.parcel.parcel_identifier !== parcel(r))
  )
    throw invalidSourceRecord;
  const site = address(r)
  const pin = parcel(r)
  const issued = localDay(r.IssueDate),
    applied = localDay(r.ApplyDate),
    closed = localDay(r.FinalizeDate)
  if (
    capture.name !==
    ['permit', id, r.PermitNumber, issued, clean(r.MainParcelNumber)]
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
  )
    throw invalidSourceRecord;
  if (!issued || (applied && applied > issued) || (closed && closed < issued))
    throw Error('Inconsistent permit dates')
  const link = (type, from, to) =>
    writeRelationship({
      type,
      from,
      to,
      name: 'relationship_' + from + '_' + to,
    })
  const source = 'source_http_request'
  // Public tenant headers are needed for replay and omitted by CLI 2.7.
  await writeJson(source, { ...req, headers: { ...req.headers, ...tenant } })
  const doc = input.capture_documents?.[capture.name]
  if (!doc) throw Error('Missing permit evidence')
  await link('source_http_request_has_source_document', source, doc)
  async function emit(type, value, name = type, group = source) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, group)
  }
  async function section(name) {
    const req = input.captures.captures.find((c) => c.name === name)?.request
    const q = req?.json,
      doc = input.capture_documents?.[name]
    if (
      !doc ||
      !input.captures.captures.some(
        (c) =>
          c.name === name &&
          c.path === 'captures/' + name + '.json' &&
          c.type === 'json',
      ) ||
      req?.url !== root + 'entity/' + name + '/search/search' ||
      req.method !== 'POST' ||
      q?.EntityId !== id ||
      q.ModuleId !== 1 ||
      q.PageNumber !== 1 ||
      q.PageSize !== 50 ||
      q.SortField !== '' ||
      q.IsSortedInAscendingOrder !== true ||
      Object.keys(q).length !== 6
    )
      throw invalidSourceRecord;
    const result = JSON.parse(await readCapture(name))
    const rows = result.Result ?? []
    if (
      (!result.Success &&
        !(result.StatusCode === 204 && result.Result === null)) ||
      !Array.isArray(rows) ||
      rows.length >= 50 ||
      rows.filter(hasInspection).length !== (result.TotalFound ?? 0) ||
      rows.some(
        (a) =>
          a.ModuleId !== 1 || a.EntityId?.toLowerCase() !== id.toLowerCase(),
      )
    )
      throw invalidSourceRecord;
    const key = source + '_' + name
    await writeJson(key, { ...req, headers: { ...req.headers, ...tenant } })
    await link('source_http_request_has_source_document', key, doc)
    return rows
  }
  const inspections = await section('inspections')
  const improvement = 'property_improvement'
  const status =
    {
      FINALED: 'Completed',
      COMPLETE: 'Completed',
      COMPLETED: 'Completed',
      ISSUED: 'Permitted',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[upper(r.PermitStatus)] || null
  await emit(improvement, {
    permit_number: r.PermitNumber,
    application_received_date: applied,
    permit_issue_date: issued,
    permit_close_date: closed,
    ...classification(r),
    improvement_status: status,
    contractor_type: null,
    completion_date: null,
  })
  await emit('normalized_address', site)
  await link(
    'property_improvement_has_address',
    improvement,
    'normalized_address',
  )
  await emit('parcel', { parcel_identifier: pin })
  await link('parcel_has_property_improvement', 'parcel', improvement)
  const property = {
    parcel_identifier: pin,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  await emit('property', property)
  await link('property_has_property_improvement', 'property', improvement)
  await emit('file', {
    name: r.PermitNumber + ' ' + r.PermitType,
    ...(/^(?:Building|BLDG PRMT) \(/i.test(r.PermitType)
      ? { document_type: 'BuildingPermit' }
      : {}),
    original_url:
      'https://energov.richmondgov.com/energov_prod/selfservice#/permit/' +
      r.PermitId,
  })
  await link('property_improvement_has_file', improvement, 'file')
  for (const [i, row] of inspections.entries()) {
    if (
      row.EntityNumber !== r.PermitNumber ||
      upper(row.Address) !== upper(r.MainAddress)
    )
      throw invalidSourceRecord;
    // Empty workflow steps are inspection options, not inspection records.
    if (!hasInspection(row)) continue
    const name = 'inspection_' + i
    const item = { permit_number: r.PermitNumber }
    if (row.InspectionNumber) item.inspection_number = row.InspectionNumber
    if (row.RequestedDate) item.requested_date = localDay(row.RequestedDate)
    if (row.ScheduledStartDate)
      item.scheduled_date = localDay(row.ScheduledStartDate)
    if (row.ActualDate && row.IsCompletedFlag)
      item.completed_date = localDay(row.ActualDate)
    if (
      [
        'Passed',
        'Failed',
        'Scheduled',
        'Cancelled',
        'Pending',
        'In Progress',
      ].includes(row.InspectionStatus)
    )
      item.inspection_status = row.InspectionStatus
    if (Object.keys(item).length === 1) throw Error('Unsupported inspection')
    await emit('inspection', item, name, source + '_inspections')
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
