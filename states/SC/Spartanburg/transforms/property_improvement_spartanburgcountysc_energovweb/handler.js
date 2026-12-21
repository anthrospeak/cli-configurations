const root =
  'https://spartanburgcountysc-energovweb.tylerhost.net/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  tenantName: 'Spartanburg County, SC',
  'Tyler-TenantUrl': 'home',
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
// EnerGov detail uses UTC. Spartanburg observes US Eastern time.
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  const y = +value.slice(0, 4)
  if (!Number.isFinite(t) || !/Z$/.test(value) || y < 2007)
    throw Error('Unsupported permit timestamp')
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  return new Date(t - hours * 3600000).toISOString().slice(0, 10)
}
function address(r) {
  const a = r.MainAddressInfo
  const norm = (s) => upper(s).replace(/,/g, '').replace(/\s+/g, ' ')
  if (
    !a ||
    a.AddressProtected ||
    upper(a.AddressType) !== 'LOCATION' ||
    a.POBox ||
    a.RuralRoute ||
    clean(a.AddressLine3) ||
    !/^([1-9]\d*[A-Z]?)$/.test(upper(a.AddressLine1)) ||
    !/[A-Z]/.test(upper(a.AddressLine2)) ||
    !/^[A-Z][A-Z '-]*$/.test(upper(a.City)) ||
    a.GeneralDelivery ||
    a.CompSite ||
    (a.County && !/^SPARTANBURG(?: COUNTY)?$/i.test(clean(a.County))) ||
    !/^[A-Z0-9' -]+$/.test(upper(a.AddressLine2)) ||
    /\b(PO BOX|UNIT|APT|SUITE|STE|LOT|AND|UNK|TBA|NA)\b/.test(
      upper(a.AddressLine2),
    ) ||
    (clean(a.UnitOrSuite) &&
      !/^(?!0+$)[A-Z0-9-]+$/.test(upper(a.UnitOrSuite))) ||
    !/^[A-Z]+$/.test(upper(a.StreetType)) ||
    [a.PreDirection, a.PostDirection].some(
      (x) => clean(x) && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(upper(x)),
    ) ||
    /\b(?:UNK|NULL|NONE|UNKNOWN|TBD|UNINCORPORATED|UNASSIGNED)\b/.test(
      upper(a.City),
    ) ||
    upper(a.State) !== 'SC' ||
    !/^(?!00000|99999)\d{5}(?:-\d{4})?$/.test(a.PostalCode) ||
    /\b(UNKNOWN|VACANT|UNASSIGNED|NONE|NULL|N\/A|UNNAMED|TBD|NO ADDRESS|NOT ASSIGNED|UNAVAILABLE)\b/.test(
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
    a.UnitOrSuite ? 'Unit/Suite: ' + a.UnitOrSuite : '',
    a.City,
    a.State,
    a.PostalCode,
  ].join(' ')
  if (norm(r.MainAddress) !== norm(line))
    throw Error('Conflicting street, unit or locality')
  const [postal_code, plus] = a.PostalCode.split('-')
  return {
    street_number: upper(a.AddressLine1),
    street_name: upper(a.AddressLine2),
    street_suffix_type: title(clean(a.StreetType)) || null,
    street_pre_directional_text: upper(a.PreDirection) || null,
    street_post_directional_text: upper(a.PostDirection) || null,
    city_name: upper(a.City),
    state_code: upper(a.State),
    postal_code,
    plus_four_postal_code: plus || null,
    unit_identifier: upper(a.UnitOrSuite) || null,
    route_number: null,
    county_name: 'Spartanburg',
    country_code: 'US',
  }
}
function classification(r) {
  const type = upper(r.PermitType),
    desc = upper(r.Description),
    work = upper(r.WorkClassName)

  const improvement_type = /ELECTRICAL/.test(type)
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
    /CHANGE OUT/.test(type) ||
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
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, name, value, source = 'permit') {
    await writeJson(name, value)
    await link(
      type + '_has_source_http_request',
      name,
      'source_http_request_' + source,
    )
  }
  const data = {}
  let id
  for (const [name, route] of [
    ['permit', 'permits/permitdetail'],
    ['fees', 'entity/fees/search/summary'],
    ['contacts', 'entity/contacts/search/search'],
  ]) {
    const request = input.captures.captures.find(
      (c) => c.name === name,
    )?.request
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
      !(
        name !== 'permit' &&
        payload.StatusCode === 204 &&
        payload.Result === null
      )
    )
      throw invalidSourceRecord;
    data[name] = payload.Result ?? []
    if (
      name === 'contacts' &&
      (!Array.isArray(data[name]) ||
        data[name].length !== (payload.TotalFound ?? 0) ||
        data[name].some(
          (row) =>
            row.ModuleId !== 1 ||
            row.EntityId?.toLowerCase() !== id.toLowerCase(),
        ))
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
    !r.Issued ||
    !/^[-A-Z0-9.]+ *$/i.test(r.PermitNumber || '') ||
    !r.IssueDate
  )
    throw invalidSourceRecord;
  if (input.captures.captures.length !== 3)
    throw invalidSourceRecord;
  const { TotalFee, TotalPaidFee, TotalUnpaidFee } = data.fees
  if (
    ![TotalFee, TotalPaidFee, TotalUnpaidFee].every(Number.isFinite) ||
    TotalFee < 0 ||
    Math.round(TotalFee * 100) !==
      Math.round((TotalPaidFee + TotalUnpaidFee) * 100)
  )
    throw Error('Missing or conflicting permit fees')
  const site = address(r)
  const pin = clean(r.MainParcelNumber || r.MainAddressInfo.ParcelNumber)
  if (
    pin &&
    (!/^[1-9]-[A-Z0-9]{2}-[A-Z0-9]{2}-\d{3}\.\d{2}$/.test(pin) ||
      (r.MainAddressInfo.ParcelNumber &&
        clean(r.MainAddressInfo.ParcelNumber) !== pin))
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
    if (
      !/\bcontractor$/i.test(clean(row.ContactTypeName)) ||
      !clean(row.GlobalEntityName)
    )
      continue
    if (
      /^(HVAC|Electrical|Plumbing|Mechanical) Contractor$/i.test(
        clean(row.ContactTypeName),
      )
    )
      trade = true
    const key = row.GlobalEntityId
    const old = contractors.get(key)
    if (
      !key ||
      (old &&
        ['FirstName', 'LastName', 'GlobalEntityName'].some(
          (k) => upper(old[k]) !== upper(row[k]),
        ))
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
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[upper(r.PermitStatus)] || null
  await emit(improvement, improvement, {
    permit_number: clean(r.PermitNumber),
    fee: TotalFee,
    permit_issue_date: issued,
    ...(applied ? { application_received_date: applied } : {}),
    ...(closed ? { permit_close_date: closed } : {}),
    ...classification(r),
    improvement_status: status,
    contractor_type:
      trade &&
      [...contractors.values()].some(
        (x) => upper(x.ContactTypeName) === 'GENERAL CONTRACTOR',
      )
        ? null
        : trade
          ? 'Specialist'
          : [...contractors.values()].some(
                (x) => upper(x.ContactTypeName) === 'GENERAL CONTRACTOR',
              )
            ? 'GeneralContractor'
            : null,
    completion_date: null,
  })
  await link(
    'property_improvement_has_source_http_request',
    improvement,
    'source_http_request_fees',
  )
  if (contractors.size)
    await link(
      'property_improvement_has_source_http_request',
      improvement,
      'source_http_request_contacts',
    )
  await emit('normalized_address', 'normalized_address', site)
  await link(
    'property_improvement_has_address',
    improvement,
    'normalized_address',
  )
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
      'https://spartanburgcountysc-energovweb.tylerhost.net/apps/selfservice#/permit/' +
      r.PermitId,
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
      [row.FirstName, row.LastName].every((s) =>
        /^[A-Za-z]+(?:[-'][A-Za-z]+)*$/.test(clean(s)),
      )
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
