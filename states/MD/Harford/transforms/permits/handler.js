const root = 'https://epermitcenter.harfordcountymd.gov/EnerGov_Prod/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  'Tyler-TenantUrl': 'home',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '')
const suffixes =
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'.split(
    ' ',
  )
function site(number, pre, street, type, post, unit, city, zip, plus) {
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const missing =
    /\b(?:UNKNOWN|NULL|NONE|UNASSIGNED|UNNAMED|TBD|N\/A|NA|UNK|VACANT|PENDING|NO ADDRESS|NO STREET|NOT ASSIGNED|UNAVAILABLE|P\.? ?O\.? BOX)\b/
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNIT|APT|SUITE|STE)\b/.test(street) ||
    street.split(' ').some((t) => direction.test(t)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    (type && !suffix) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    !/^21\d{3}$/.test(zip) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (unit && (!/^[A-Z0-9]+(?:[-. /][A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit))) ||
    missing.test([street, city, unit].join(' '))
  )
    return null
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
    county_name: 'Harford',
    state_code: 'MD',
    country_code: 'US',
  }
}
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  const y = new Date(t).getUTCFullYear()
  if (
    !Number.isFinite(t) ||
    !/Z$/.test(value) ||
    y < 2007 ||
    new Date(t).toISOString().slice(0, 19) !== value.slice(0, 19)
  )
    return false
  // Eastern daylight saving transitions since 2007.
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  return new Date(t - hours * 3600000).toISOString().slice(0, 10)
}
function premise(r) {
  const a = r.MainAddressInfo
  if (
    !a ||
    a.AddressProtected !== false ||
    clean(a.AddressType) !== 'SITE' ||
    a.POBox ||
    a.RuralRoute ||
    a.GeneralDelivery ||
    clean(a.AddressLine3) ||
    clean(a.State) !== 'MD' ||
    (a.ParcelNumber && a.ParcelNumber !== r.MainParcelNumber) ||
    (a.County && !/^HARFORD( COUNTY)?$/.test(clean(a.County)))
  )
    return null
  const fields = [
    a.AddressLine1,
    a.PreDirection,
    a.AddressLine2,
    a.StreetType,
    a.PostDirection,
    a.UnitOrSuite,
  ]
  if (fields.some((v) => v != null && typeof v !== 'string')) return null
  const line = clean([...fields, a.City + ', MD', a.PostalCode].filter(Boolean).join(' '))
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(clean(a.PostalCode))
  if (!zip || line !== clean(r.MainAddress)) return null
  return site(...fields.map(clean), clean(a.City), zip[1], zip[2])
}
function classify(r) {
  const work = clean(r.WorkClassName),
    type = clean(r.PermitType)
  if (/^BUILDING\b/.test(type)) {
    if (work === 'ADDITION') return 'BuildingAddition'
    if (work === 'DEMOLITION') return 'Demolition'
    if (/\(RESIDENTIAL\)/.test(type)) return 'ResidentialConstruction'
    if (/\(COMMERCIAL\)/.test(type)) return 'CommercialConstruction'
    return 'GeneralBuilding'
  }
  for (const [prefix, kind] of Object.entries({
    ELECTRICAL: 'Electrical',
    PLUMBING: 'Plumbing',
    MECHANICAL: 'MechanicalHVAC',
    'FUEL GAS': 'GasInstallation',
    'DPW WS - CONNECTION': 'UtilitiesConnection',
    'DRIVEWAY ACCESS': 'DrivewayPermit',
  }))
    if (type.startsWith(prefix)) return kind
  return null
}
export async function handler({
  input,
  map,
  readCapture,
  writeJson,
  writeRelationship,
  reject,
  block,
  skip,
  retry,
}) {
  const caps = input.captures?.captures
  if (!Array.isArray(caps)) return block('UNSUPPORTED_CAPTURE_FORMAT')
  if (caps.length !== 2) return reject('INVALID_CAPTURE_COUNT')
  if (!input.capture_documents?.permit || !input.capture_documents?.inspections)
    return block('EMBED_CAPTURE_REQUIRED')
  if (input.captures.sourceUrl !== root + 'permits/permitdetail')
    return reject('PERMIT_SOURCE_CONFLICT')
  const sources = {},
    data = {}
  let id
  for (const [name, route] of [
    ['permit', 'permits/permitdetail'],
    ['inspections', 'entity/inspections/search/search'],
  ]) {
    const request = caps.find((c) => c?.name === name)?.request
    const body = request?.json,
      key = body?.EntityId
    if (
      request?.url !== root + route ||
      request.method !== 'POST' ||
      body?.ModuleId !== 1 ||
      typeof key !== 'string' ||
      !guid.test(key) ||
      (id && key !== id) ||
      (name === 'inspections' && (body.PageNumber !== 1 || body.PageSize !== 50))
    )
      return reject('PERMIT_REQUEST_CONFLICT')
    id = key
    const raw = await readCapture(name)
    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      return reject('INVALID_PERMIT_JSON')
    }
    if ([429, 502, 503, 504].includes(payload?.StatusCode)) return retry('TEMPORARY_PERMIT_FAILURE')
    if (
      !(payload?.Success === true && payload.StatusCode === 200) &&
      !(name === 'inspections' && payload?.StatusCode === 204 && payload.Result === null)
    )
      return reject('INVALID_PERMIT_RESPONSE')
    data[name] = payload
    // Retain public routing headers omitted by the CLI capture manifest.
    sources[name] = { ...request, headers: { ...request.headers, ...tenant } }
  }
  const r = data.permit.Result
  if (
    typeof r?.PermitId !== 'string' ||
    r.PermitId.toLowerCase() !== id.toLowerCase() ||
    r.Issued !== true ||
    typeof r.PermitNumber !== 'string' ||
    !/^[-A-Z0-9.]+$/i.test(r.PermitNumber)
  )
    return reject('PERMIT_IDENTITY_CONFLICT')
  const address = premise(r),
    pin = r.MainParcelNumber
  if (
    !address ||
    typeof pin !== 'string' ||
    !/^(?!0{8})\d{8}$/.test(pin) ||
    /\b(?:MULTI[- ]?PARCEL|MULTIPLE (?:PARCELS|ADDRESSES|HOMES))\b/.test(clean(r.Description))
  )
    return reject('AMBIGUOUS_PERMIT_SITE')
  const issue = localDay(r.IssueDate),
    applied = localDay(r.ApplyDate),
    closed = localDay(r.FinalizeDate)
  if (
    !issue ||
    applied === false ||
    closed === false ||
    (applied && applied > issue) ||
    (closed && closed < issue)
  )
    return reject('INVALID_PERMIT_DATES')
  const type = classify(r)
  if (!type) return skip('UNMAPPED_PERMIT_TYPE')
  const status = {
    ISSUED: 'Permitted',
    COMPLETED: 'Completed',
    'CO ISSUED': 'Completed',
    'NOTICE OF COMPLETION ISSUED': 'Completed',
    FINALED: 'Completed',
    CANCELLED: 'Cancelled',
    'ON HOLD': 'OnHold',
  }
  const action = {
    ADDITION: 'Addition',
    NEW: 'New',
    REPAIR: 'Repair',
    ALTERATION: 'Alteration',
    REPLACEMENT: 'Replacement',
  }
  const permit = {
    permit_number: r.PermitNumber,
    permit_issue_date: issue,
    improvement_type: type,
    improvement_status: status[clean(r.PermitStatus)] || null,
    improvement_action: action[clean(r.WorkClassName)] || null,
    contractor_type: null,
    completion_date: null,
  }
  if (applied) permit.application_received_date = applied
  if (closed) permit.permit_close_date = closed
  if (data.inspections.StatusCode === 200 && !Array.isArray(data.inspections.Result))
    return reject('INVALID_INSPECTIONS')
  const rows = data.inspections.Result ?? []
  if (!Array.isArray(rows) || rows.length >= 50) return reject('INCOMPLETE_INSPECTIONS')
  const items = [],
    seen = new Set()
  for (const [index, row] of rows.entries()) {
    if (
      row?.ModuleId !== 1 ||
      typeof row.EntityId !== 'string' ||
      row.EntityId.toLowerCase() !== id.toLowerCase() ||
      row.EntityNumber !== r.PermitNumber ||
      clean(row.Address) !== clean(r.MainAddress)
    )
      return reject('INSPECTION_CONFLICT')
    // EnerGov also returns unused inspection workflow slots.
    if (
      !(
        row.InspectionId ||
        row.InspectionStatus ||
        row.InspectionNumber ||
        row.RequestedDate ||
        row.ScheduledStartDate ||
        row.ActualDate
      )
    )
      continue
    const number = row.InspectionNumber
    if (typeof number !== 'string' || !number.trim() || seen.has(number))
      return reject('INVALID_INSPECTION_NUMBER')
    seen.add(number)
    const item = { inspection_number: number, permit_number: r.PermitNumber }
    for (const [field, date] of [
      ['requested_date', row.RequestedDate],
      ['scheduled_date', row.ScheduledStartDate],
      ['completed_date', row.IsCompletedFlag && row.ActualDate],
    ]) {
      if (!date) continue
      item[field] = localDay(date)
      if (!item[field]) return reject('INVALID_INSPECTION_DATE')
    }
    if (
      ['Passed', 'Failed', 'Pending', 'Scheduled', 'Cancelled', 'In Progress'].includes(
        row.InspectionStatus,
      )
    )
      item.inspection_status = row.InspectionStatus
    items.push({ item, index })
  }
  if (items.length !== (data.inspections.TotalFound ?? 0))
    return reject('INSPECTION_COUNT_CONFLICT')
  function trace(entity, value, fields, path = [], capture = 'permit') {
    for (const [field, key] of Object.entries(fields))
      if (value[field] != null) map(capture, ['Result', ...path, key], { entity, field })
  }
  for (const entity of ['property', 'parcel'])
    map('permit', ['Result', 'MainParcelNumber'], { entity, field: 'parcel_identifier' })
  trace(
    'normalized_address',
    address,
    {
      street_number: 'AddressLine1',
      street_name: 'AddressLine2',
      street_pre_directional_text: 'PreDirection',
      street_post_directional_text: 'PostDirection',
      street_suffix_type: 'StreetType',
      unit_identifier: 'UnitOrSuite',
      city_name: 'City',
      postal_code: 'PostalCode',
      plus_four_postal_code: 'PostalCode',
      state_code: 'State',
    },
    ['MainAddressInfo'],
  )
  trace('property_improvement', permit, {
    permit_number: 'PermitNumber',
    permit_issue_date: 'IssueDate',
    permit_close_date: 'FinalizeDate',
    application_received_date: 'ApplyDate',
    improvement_status: 'PermitStatus',
    improvement_type: 'PermitType',
    improvement_action: 'WorkClassName',
  })
  if (type === 'BuildingAddition')
    map('permit', ['Result', 'WorkClassName'], {
      entity: 'property_improvement',
      field: 'improvement_type',
    })
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, value, name = type, source = 'permit') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }
  for (const [name, request] of Object.entries(sources)) {
    const ref = 'source_http_request_' + name
    await writeJson(ref, request)
    await link('source_http_request_has_source_document', ref, input.capture_documents[name])
  }
  await emit('property_improvement', permit)
  await emit('normalized_address', address)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('parcel', { parcel_identifier: pin })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await emit('property', {
    parcel_identifier: pin,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await emit('file', {
    document_type: 'BuildingPermit',
    name: r.PermitNumber + ' ' + r.PermitType,
    original_url:
      'https://epermitcenter.harfordcountymd.gov/EnerGov_Prod/selfservice#/permit/' + r.PermitId,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  for (const [i, { item, index }] of items.entries()) {
    const name = 'inspection_' + i
    trace(
      name,
      item,
      {
        inspection_number: 'InspectionNumber',
        permit_number: 'EntityNumber',
        inspection_status: 'InspectionStatus',
        requested_date: 'RequestedDate',
        scheduled_date: 'ScheduledStartDate',
        completed_date: 'ActualDate',
      },
      [index],
      'inspections',
    )
    await emit('inspection', item, name, 'inspections')
    await link('property_improvement_has_inspection', 'property_improvement', name)
  }
}
