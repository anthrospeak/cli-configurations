const root = 'https://energovweb.myokaloosa.com/energov_prod/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  tenantName: 'Okaloosa County',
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
// EnerGov detail uses UTC. Okaloosa observes US Central time.
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  const y = +value.slice(0, 4)
  if (!Number.isFinite(t) || !/Z$/.test(value) || y < 2007)
    throw Error('Unsupported permit timestamp')
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 8) && t < sunday(10, 1, 7) ? 5 : 6
  return new Date(t - hours * 3600000).toISOString().slice(0, 10)
}
function address(r) {
  const a = r.MainAddressInfo
  const norm = (s) => upper(s).replace(/,/g, '').replace(/\s+/g, ' ')
  // The first line can include an exact copy of the structured road.
  const unit = upper(a?.UnitOrSuite).replace(/^(?:UNIT |APT |SUITE |STE |# ?)/, '')
  const first = upper(a?.AddressLine1).split(' ')
  const number = first.shift()
  const road = [a?.PreDirection, a?.AddressLine2, a?.StreetType, a?.PostDirection]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  if (
    !a ||
    (clean(a.UnitOrSuite) && (!unit || /^(?:UNIT|APT|SUITE|STE|TBA|TEST|-+)$/.test(unit))) ||
    (first.length && first.join(' ') !== road) ||
    /^9{5,}$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(upper(a.AddressLine2)) ||
    !/^[A-Z]{2,6}$/.test(upper(a.StreetType)) ||
    /^(0+|NA|UNKNOWN|NULL|TBD|NONE)$/.test(unit) ||
    /\b(?:PO BOX|P O BOX|NO STREET|NO NAME|VARIOUS|NOT AVAILABLE|TEST|REDACTED|NA|MULTIPLE)\b/.test(
      road,
    ) ||
    a.AddressProtected ||
    (clean(a.Country) && !/^US(A)?$/.test(upper(a.Country))) ||
    upper(a.AddressType) !== 'LOCATION' ||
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
    (clean(a.County) && !/^OKALOOSA(?: COUNTY)?$/.test(upper(a.County))) ||
    (clean(r.MainParcelNumber) &&
      !/^\d\d-\d[NS]-\d\d(?:-[A-Z0-9]{4}){3}$/.test(clean(r.MainParcelNumber))) ||
    /\b(?:TBA|MASKED|CONFIDENTIAL|WITHHELD|NO CITY|NO SITE|INVALID|EXEMPT|UNNAMED|NOT PROVIDED|X+)\b/.test(
      upper(r.MainAddress),
    ) ||
    a.GeneralDelivery ||
    /\b(?:UNK|NULL|NONE|UNKNOWN|TBD|UNINCORPORATED|UNASSIGNED)\b/.test(upper(a.City)) ||
    upper(a.State) !== 'FL' ||
    !/^325\d{2}(?:-\d{4})?$/.test(clean(a.PostalCode)) ||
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
    street_suffix_type: title(clean(a.StreetType)) || null,
    street_pre_directional_text: upper(a.PreDirection) || null,
    street_post_directional_text: upper(a.PostDirection) || null,
    city_name: upper(a.City),
    state_code: upper(a.State),
    postal_code,
    plus_four_postal_code: plus || null,
    unit_identifier: unit || null,
    route_number: null,
    county_name: 'Okaloosa',
    country_code: 'US',
  }
}

function classification(r) {
  const type = upper(r.PermitType),
    work = upper(r.WorkClassName),
    desc = upper(r.Description)
  const improvement_type =
    [
      [/WINDOW/, 'ExteriorOpeningsAndFinishes'],
      [/GENERAL REPAIR/, 'GeneralBuilding'],
      [/BUILDING RESIDENTIAL.*ADDITION/, 'BuildingAddition'],
      [/BUILDING RESIDENTIAL/, 'ResidentialConstruction'],
      [/BUILDING COMMERCIAL/, 'CommercialConstruction'],
      [/GAS TRADE/, 'GasInstallation'],
      [/FIRE ALARM/, 'FireProtectionSystem'],
      [/DEMOLITION/, 'Demolition'],
      [/POOL/, 'PoolSpaInstallation'],
      [/ELECTRIC/, 'Electrical'],
      [/HVAC|MECHANICAL/, 'MechanicalHVAC'],
      [/PLUMBING/, 'Plumbing'],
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
      : /\b(?:REPLACEMENT|REPLACE|CHANGE OUT|CHANGEOUT|RE-?ROOF)\b/.test(desc + ' ' + type)
        ? 'Replacement'
        : /\bREPAIR\b/.test(work)
          ? 'Repair'
          : /\b(?:ALTERATION|RENOVATION)\b/.test(work)
            ? 'Alteration'
            : /\bADDITION\b/.test(work)
              ? 'Addition'
              : /^NEW\b/.test(work) ||
                  /^INSTALLATION OF A NEW\b/.test(desc) ||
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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const capture = input.captures.captures.find((c) => c.name.startsWith('permit-')),
    req = capture?.request
  const id = req?.json?.EntityId
  if (
    input.captures.captures.length !== 3 ||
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
    r.IsLoggedIn !== false ||
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    !/^[A-Z0-9]+(?: *- *[A-Z0-9.]+)+$/i.test(r.PermitNumber || '') ||
    !r.PermitType ||
    /certificate of occupancy|^notice\b/i.test(r.PermitType)
  )
    throw invalidSourceRecord;
  const site = address(r)
  const pin = r.MainParcelNumber?.trim() || r.MainAddressInfo.ParcelNumber?.trim()
  if (
    (pin && !/^\d\d-\d[NS]-\d\d(?:-[A-Z0-9]{4}){3}$/.test(pin)) ||
    (clean(r.MainAddressInfo.ParcelNumber) && clean(r.MainAddressInfo.ParcelNumber) !== clean(pin))
  )
    throw invalidSourceRecord;
  const issued = localDay(r.IssueDate),
    applied = localDay(r.ApplyDate),
    closed = localDay(r.FinalizeDate)
  if (
    capture.name !==
    ['permit', id, r.PermitNumber, issued]
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
  )
    throw invalidSourceRecord;
  if (!issued || (applied && applied > issued) || (closed && closed < issued))
    throw Error('Inconsistent permit dates')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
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
      (!result.Success && !(result.StatusCode === 204 && result.Result === null)) ||
      !Array.isArray(rows) ||
      rows.length >= 50 ||
      (name === 'contacts' ? rows.length : rows.filter(hasInspection).length) !==
        (result.TotalFound ?? 0) ||
      rows.some((a) => a.ModuleId !== 1 || a.EntityId?.toLowerCase() !== id.toLowerCase())
    )
      throw invalidSourceRecord;
    const key = source + '_' + name
    await writeJson(key, { ...req, headers: { ...req.headers, ...tenant } })
    await link('source_http_request_has_source_document', key, doc)
    return rows
  }
  const contacts = await section('contacts'),
    inspections = await section('inspections')
  const contractors = new Map()
  let trade = false
  for (const row of contacts) {
    const role = clean(row.ContactTypeName)
    if (
      !/^(?:(?:General |HVAC |Electrical |Plumbing |Mechanical )?Contractor|Electrician|Plumber)$/i.test(
        role,
      )
    )
      continue
    if (/^(Electrician|Plumber)$/i.test(role)) trade = true
    if (
      !/[A-Z]/.test(upper(row.GlobalEntityName)) ||
      /^(?:N\/A|UNKNOWN|REDACTED|NONE)$/.test(upper(row.GlobalEntityName))
    )
      continue
    if (/^(HVAC|Electrical|Plumbing|Mechanical) Contractor$/i.test(clean(row.ContactTypeName)))
      trade = true
    const key = row.GlobalEntityId
    const old = contractors.get(key)
    if (
      !key ||
      (old &&
        ['FirstName', 'LastName', 'GlobalEntityName'].some((k) => upper(old[k]) !== upper(row[k])))
    )
      throw invalidSourceRecord;
    contractors.set(key, row)
  }

  const improvement = 'property_improvement'
  const status =
    {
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
    contractor_type:
      trade && !contacts.some((row) => /^contractor$/i.test(clean(row.ContactTypeName)))
        ? 'Specialist'
        : null,
    completion_date: null,
  })
  if (trade)
    await link('property_improvement_has_source_http_request', improvement, source + '_contacts')
  await emit('normalized_address', site)
  await link('property_improvement_has_address', improvement, 'normalized_address')
  if (pin) {
    await emit('parcel', { parcel_identifier: pin })
    await link('parcel_has_property_improvement', 'parcel', improvement)
    const property = {
      parcel_identifier: pin,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    }
    await emit('property', property)
    await link('property_has_property_improvement', 'property', improvement)
  }
  await emit('file', {
    name: r.PermitNumber + ' ' + r.PermitType,
    ...(/^(Residential|Commercial|In-Ground Pool)/i.test(r.PermitType)
      ? { document_type: 'BuildingPermit' }
      : {}),
    original_url:
      'https://energovweb.myokaloosa.com/energov_prod/selfservice#/permit/' + r.PermitId,
  })
  await link('property_improvement_has_file', improvement, 'file')
  for (const [i, row] of [...contractors.values()].entries()) {
    const company = 'company_' + i
    await emit(
      'company',
      { name: clean(row.GlobalEntityName), sunbiz_document_number: null },
      company,
      source + '_contacts',
    )
    await link('property_improvement_has_contractor', improvement, company)
    const given = upper(row.FirstName).match(
      /^([A-Z]+(?:[-'][A-Z]+)*)(?: ([A-Z]))?(?: (II|III|IV))?$/,
    )
    if (given && /^[A-Za-z]+(?:[-'][A-Za-z]+)*$/.test(clean(row.LastName))) {
      const person = 'person_' + i
      await emit(
        'person',
        {
          first_name: title(given[1]),
          last_name: title(clean(row.LastName)),
          middle_name: given[2] || null,
          prefix_name: null,
          suffix_name: given[3] || null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        person,
        source + '_contacts',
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
