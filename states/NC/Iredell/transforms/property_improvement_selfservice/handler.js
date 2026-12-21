const root = 'https://selfservice.iredellcountync.gov/energov_prod/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  tenantName: 'Iredell County, NC',
  'Tyler-TenantUrl': 'home',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()

// EnerGov detail uses UTC. Iredell observes US Eastern time.
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  const y = +value.slice(0, 4)
  if (!Number.isFinite(t) || !/Z$/.test(value) || y < 2007) throw Error('Unsupported permit timestamp')
  const sunday = (m, d, h) => Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  return new Date(t - hours * 3600000).toISOString().slice(0, 10)
}
function street(line) {
  const match = /^(.+?) (?:UNIT |STE |SUITE |APT |#\s*)([A-Z0-9-]+)$/.exec(line)
  const parts = (match ? match[1] : line).split(' ')
  const number = parts.shift()
  const dir = /^(N|S|E|W|NW|NE|SE|SW)$/
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^(?:ST|AVE|BLVD|CIR|CT|DR|LN|PKWY|PL|RD|TER|TRL|WAY|HWY|LOOP|PATH|PASS|WALK|CV|TRCE|GRV|PT|RUN|XING|RDG|GLN|MTN|SQ|EXT|ALY|PLZ)$/.test(
      suffix,
    ) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|PO BOX|P O BOX|LOT|AND)\b/.test(name) ||
    /\b(?:UNK|UNKNOWN|NULL|NONE|UNASSIGNED|UNNAMED|UNAVAILABLE|NO STREET|NO SITUS|NO ADDRESS|NOT ASSIGNED|TBD|TBA|NOT AVAILABLE|VACANT|NA|N\/A|PENDING)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Iredell',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: match?.[2] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function address(r) {
  const a = r.MainAddressInfo
  const line = upper(a?.AddressLine1),
    city = upper(a?.City),
    zip = clean(a?.PostalCode)
  if (
    !a ||
    a.AddressProtected ||
    a.AddressType !== 'Location' ||
    a.POBox ||
    a.RuralRoute ||
    a.GeneralDelivery ||
    [a.AddressLine2, a.AddressLine3, a.PreDirection, a.PostDirection, a.StreetType].some(clean) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    /\b(?:UNKNOWN|NULL|NONE|UNASSIGNED|UNINCORPORATED|TBD|NA)\b/.test(city) ||
    upper(a.State) !== 'NC' ||
    !/^(?!00000|99999)\d{5}(?:-\d{4})?$/.test(zip) ||
    upper(r.MainAddress) !== upper([line, a.UnitOrSuite, city + ', NC', zip].join(' '))
  )
    throw invalidSourceRecord;
  const site = street(line)
  if (clean(a.UnitOrSuite)) {
    if (
      site.unit_identifier ||
      !/^[A-Z0-9-]+$/.test(upper(a.UnitOrSuite)) ||
      /^(?:NONE|UNKNOWN|UNASSIGNED|NULL|TBD)$/.test(upper(a.UnitOrSuite))
    )
      throw invalidSourceRecord;
    site.unit_identifier = upper(a.UnitOrSuite)
  }
  return {
    ...site,
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
}
function classification(r) {
  const type = upper(r.PermitType),
    work = upper(r.WorkClassName),
    desc = upper(r.Description)
  if (/(?:2|TWO|MULTIPLE) (?:HOUSES|PARCELS|HOMES|ADDRESSES)|MULTI[- ]?PARCEL/.test(desc))
    throw invalidSourceRecord;
  const improvement_type =
    work === 'PIER'
      ? 'DockAndShore'
      : /ADDITION/.test(work)
        ? 'BuildingAddition'
        : /SINGLE FAMILY|ACCESSORY STRUCTURE/.test(work) || /RESIDENTIAL|TO A HOME/.test(type)
          ? 'ResidentialConstruction'
          : /ELECTRICAL/.test(type)
            ? 'Electrical'
            : /PLUMBING/.test(type)
              ? 'Plumbing'
              : /MECHANICAL/.test(type)
                ? 'MechanicalHVAC'
                : /GAS PIPING/.test(type)
                  ? 'GasInstallation'
                  : /POOL/.test(type)
                    ? 'PoolSpaInstallation'
                    : null
  if (!improvement_type) throw Error('Unsupported permit class')
  const improvement_action = /ADDITION/.test(work)
    ? 'Addition'
    : /^NEW /.test(type) || /\bNEW (?:DOCK|PIER)\b/.test(desc)
      ? 'New'
      : /REMODEL/.test(work)
        ? /\bREPAIRS?\b/.test(desc)
          ? 'Repair'
          : /\bREPLACEMENT\b/.test(desc)
            ? 'Replacement'
            : 'Alteration'
        : /\bREPLACEMENT\b/.test(desc)
          ? 'Replacement'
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
        // EnerGov includes empty workflow options alongside inspection records.
        data[name].filter(hasInspection).length !== (payload.TotalFound ?? 0) ||
        data[name].some((row) => row.ModuleId !== 1 || row.EntityId?.toLowerCase() !== id.toLowerCase()))
    )
      throw Error('Incomplete or conflicting ' + name)
    // CLI 2.7 omits public tenant routing headers from the manifest. Replay requires them.
    const source = 'source_http_request_' + name
    await writeJson(source, { ...request, headers: { ...request.headers, ...tenant } })
    const doc = input.capture_documents?.[name]
    if (!doc) throw Error('Missing embedded permit document')
    await link('source_http_request_has_source_document', source, doc)
  }
  const { permit: r, inspections } = data
  if (
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    !r.Issued ||
    !/^[-A-Z0-9.]+$/i.test(r.PermitNumber || '') ||
    !r.IssueDate
  )
    throw invalidSourceRecord;
  if (input.captures.captures.length !== 2) throw invalidSourceRecord;
  const site = address(r)
  const pin = r.MainParcelNumber?.trim()
  if (
    pin &&
    (!/^(?!0{10})\d{10}\.\d{3}$/.test(clean(pin)) ||
      (r.MainAddressInfo.ParcelNumber && clean(r.MainAddressInfo.ParcelNumber) !== clean(pin)))
  )
    throw invalidSourceRecord;
  const issued = localDay(r.IssueDate)
  const applied = localDay(r.ApplyDate)
  const closed = localDay(r.FinalizeDate)
  const improvement = 'property_improvement'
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
    permit_number: r.PermitNumber,
    permit_issue_date: issued,
    ...(applied && applied <= issued ? { application_received_date: applied } : {}),
    ...(closed && closed >= issued ? { permit_close_date: closed } : {}),
    ...classification(r),
    improvement_status: status,
    contractor_type: null,
    completion_date: null,
  })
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
      'https://selfservice.iredellcountync.gov/energov_prod/selfservice#/permit/' + r.PermitId,
  })
  await link('property_improvement_has_file', improvement, 'file')
  for (const [i, row] of inspections.entries()) {
    if (row.EntityNumber !== r.PermitNumber || upper(row.Address) !== upper(r.MainAddress))
      throw invalidSourceRecord;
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
