const root = 'https://yubacountyca-energovweb.tylerhost.net/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  tenantName: 'YubaCountyCAProd',
  'Tyler-TenantUrl': 'YubaCountyCAProd',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
const title = (s) => s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (v) => v.toUpperCase())
// EnerGov detail uses UTC. Yuba observes US Pacific time.
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  const y = +value.slice(0, 4)
  if (!Number.isFinite(t) || !/Z$/.test(value) || y < 2007)
    throw Error('Unsupported permit timestamp')
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 10) && t < sunday(10, 1, 9) ? 7 : 8
  return new Date(t - hours * 3600000).toISOString().slice(0, 10)
}
const suffixes = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  LOOP: 'Loop',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  WAY: 'Way',
  SQUARE: 'Sq',
  RIDGE: 'Rdg',
  CROSSING: 'Xing',
  CREEK: 'Crk',
}
for (const value of Object.values(suffixes)) suffixes[value.toUpperCase()] = value
const direction = /^(N|S|W|E|NE|NW|SE|SW)$/
const placeholder =
  /\b(UNNAMED|UNKNOWN|UNASSIGNED|UNDETERMINED|UNADDRESSED|UNDESIGNATED|TO BE DETERMINED|NO STREET|NOT AVAILABLE|NO SITUS|NO SITE|NOT PROVIDED|UNAVAILABLE|NO ADDRESS|NOT ASSIGNED|NONE|NULL|UNK|TBD|VACANT|UNINCORPORATED|ADDRESS PENDING|NA)\b/
function situs(line, locality) {
  if (placeholder.test(line + ' ' + locality)) throw Error('Placeholder address')
  const town = /^([A-Z][A-Z '.-]*) CA(?: (9\d{4})(?:-(\d{4}))?)?$/.exec(locality)
  const street =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:APT |STE |SUITE |UNIT |SPC |SPACE |#) *#?([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (!town || !street || /\b(UNIT|APT|STE|SUITE|SPACE|SPC|PO BOX|P O BOX)\b/.test(street[2]))
    throw invalidSourceRecord;
  if (
    (street[3] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(street[3])) ||
    /^(?:\d+ |P[.]? ?O[.]? BOX )/.test(street[2]) ||
    /\b(?:BLDG|BUILDING|FLOOR|RM|ROOM)\b/.test(street[2])
  )
    throw invalidSourceRecord;
  const words = street[2].replace(/\./g, '').split(' ')
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffix = words.length > 1 && suffixes[words.at(-1)]
  if (suffix) words.pop()
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some((w) => direction.test(w)) ||
    !/[A-Z]/.test(words.join(' ')) ||
    (!suffix && !/^(?:STATE )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(words.join(' ')))
  )
    throw Error('Ambiguous street or unmarked unit')
  return {
    street_number: street[1],
    street_name: words.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: street[3] || null,
    route_number: null,
    city_name: town[1],
    postal_code: town[2] || null,
    plus_four_postal_code: town[3] || null,
    county_name: 'Yuba',
    state_code: 'CA',
    country_code: 'US',
  }
}
function address(r) {
  const a = r.MainAddressInfo
  if (
    !a ||
    a.AddressProtected !== false ||
    upper(a.AddressType) !== 'LOCATION' ||
    a.POBox ||
    a.RuralRoute ||
    a.GeneralDelivery ||
    clean(a.AddressLine3) ||
    !clean(a.City) ||
    upper(a.State) !== 'CA' ||
    (clean(a.County) && !/^YUBA( COUNTY)?$/.test(upper(a.County))) ||
    (clean(a.PostalCode) && !/^9\d{4}(?:-\d{4})?$/.test(clean(a.PostalCode)))
  )
    throw invalidSourceRecord;
  const street = upper(
    [a.AddressLine1, a.PreDirection, a.AddressLine2, a.StreetType, a.PostDirection].join(' '),
  )
  const town = upper([a.City, a.State, a.PostalCode].join(' '))
  const unit = upper(a.UnitOrSuite)
  if (!/^[1-9]\d*[A-Z]?$/.test(upper(a.AddressLine1)) || !clean(a.AddressLine2))
    throw Error('Missing street')
  if (upper(r.MainAddress).replace(/, */g, ' ') !== upper([street, unit, town].join(' ')))
    throw invalidSourceRecord;
  const parsed = situs(street, town)
  if (unit) {
    if (/^(UNIT|SUITE|APT|STE|SPC|SPACE)$/.test(unit)) throw invalidSourceRecord;
    const code = unit.replace(/^(?:(?:UNIT|APT|STE|SUITE|SPC|SPACE) +)?#? */, '')
    if (
      !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(code) ||
      placeholder.test(code) ||
      (parsed.unit_identifier && parsed.unit_identifier !== code)
    )
      throw Error('Unclear permit unit')
    parsed.unit_identifier = code
  }
  return parsed
}

function classification(r) {
  const type = upper(r.PermitType)
  const work = upper(r.WorkClassName)
  const desc = upper(r.Description)
  let improvement_type = null
  if (/^(?:REROOF|ROOFING)/.test(type)) improvement_type = 'Roofing'
  else if (/^SOLAR|\bPHOTOVOLTAIC\b/.test(type)) improvement_type = 'Solar'
  else if (/^ELECTRICAL/.test(type)) improvement_type = 'Electrical'
  else if (/^MECHANICAL/.test(type)) improvement_type = 'MechanicalHVAC'
  else if (/^PLUMBING/.test(type)) improvement_type = 'Plumbing'
  else if (/^BUILDING \(RESIDENTIAL\)/.test(type)) improvement_type = 'ResidentialConstruction'
  else if (/^BUILDING \(NON-RESIDENTIAL\)/.test(type)) improvement_type = 'GeneralBuilding'
  else if (/^DEMOLITION/.test(type)) improvement_type = 'Demolition'
  else if (/^POOL|^SPA\b/.test(type)) improvement_type = 'PoolSpaInstallation'
  let improvement_action = null
  if (/\b(REPLACE|REPLACEMENT|CHANGEOUT|REROOF)\b/.test(work + ' ' + desc))
    improvement_action = 'Replacement'
  else if (/^(REMODEL|ALTERATION|RENOVATION|TENANT IMPROVEMENT)$/.test(work))
    improvement_action = 'Alteration'
  else if (/^ADDITION\b/.test(work)) improvement_action = 'Addition'
  else if (/^NEW\b/.test(work)) improvement_action = 'New'
  else if (/^REPAIR$/.test(work)) improvement_action = 'Repair'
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
        // EnerGov includes empty workflow options alongside inspection records.
        (name === 'contacts' ? data[name].length : data[name].filter(hasInspection).length) !==
          (payload.TotalFound ?? 0) ||
        data[name].some(
          (row) => row.ModuleId !== 1 || row.EntityId?.toLowerCase() !== id.toLowerCase(),
        ))
    )
      throw Error('Incomplete or conflicting ' + name)
    // CLI 2.7 omits public tenant routing headers from the manifest. Replay requires them.
    const source = 'source_http_request_' + name
    await writeJson(source, { ...request, headers: { ...request.headers, ...tenant } })
    const doc = input.capture_documents?.[name]
    if (!doc) throw Error('Missing source document')
    await link('source_http_request_has_source_document', source, doc)
  }
  const { permit: r, contacts, inspections } = data
  if (
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    !r.Issued ||
    !/^[-A-Z0-9.]+$/i.test(r.PermitNumber || '') ||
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
  const site = address(r)
  const pin = clean(r.MainParcelNumber) || clean(r.MainAddressInfo.ParcelNumber)
  if (
    pin &&
    (!/^(?!0{12}$)\d{12}$/.test(pin) ||
      (r.MainAddressInfo.ParcelNumber && clean(r.MainAddressInfo.ParcelNumber) !== pin))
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
      'CERTIFICATE ISSUED': 'Permitted',
      VOID: 'Cancelled',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[upper(r.PermitStatus)] || null
  await emit(improvement, improvement, {
    permit_number: r.PermitNumber,
    fee: TotalFee,
    permit_issue_date: issued,
    ...(applied && applied <= issued ? { application_received_date: applied } : {}),
    ...(closed && closed >= issued ? { permit_close_date: closed } : {}),
    ...classification(r),
    improvement_status: status,
    contractor_type: trade ? 'Specialist' : null,
    completion_date: null,
  })
  await link(
    'property_improvement_has_source_http_request',
    improvement,
    'source_http_request_fees',
  )
  if (trade)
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
    name: r.PermitNumber + ' ' + r.PermitType,
    original_url:
      'https://yubacountyca-energovweb.tylerhost.net/apps/selfservice#/permit/' + r.PermitId,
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
    if (
      [row.FirstName, row.LastName].every((s) => /^[A-Za-z]+(?:[-'][A-Za-z]+)*$/.test(clean(s)))
    ) {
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
    if (row.ActualDate && row.IsCompletedFlag) {
      item.completed_date = localDay(row.ActualDate)
    }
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
