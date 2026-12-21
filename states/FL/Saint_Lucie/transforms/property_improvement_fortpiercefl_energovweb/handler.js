const clean = (v) => (v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
function address(row) {
  const a = row.Address
  if (
    a?.AddressTypeName !== 'Location' ||
    a.IsMain !== true ||
    a.StateName !== 'FL' ||
    a.CountryTypeName !== 'US' ||
    a.POBox ||
    a.RuralRoute
  )
    throw invalidSourceRecord;
  const number = clean(a.AddressLine1),
    name = clean(a.AddressLine2),
    city = clean(a.City)
  const zip = clean(a.PostalCode),
    unit = clean(a.UnitOrSuite),
    qualifier = clean(a.AddressLine3)
  const dir = /^(N|S|E|W|NE|NW|SE|SW)?$/
  const pre = clean(a.PreDirection),
    post = clean(a.PostDirection)
  const suffix = clean(a.StreetTypeName)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9 '\-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z][A-Z '\-]*$/.test(city) ||
    !/^34\d{3}(-\d{4})?$/.test(zip) ||
    /^0+$/.test(unit) ||
    !dir.test(pre) ||
    !dir.test(post) ||
    !/^[A-Z]*$/.test(suffix) ||
    (qualifier && (!unit || !/^(APT|UNIT|STE|SUITE|#)$/.test(qualifier))) ||
    (unit && !/^[A-Z0-9][A-Z0-9 -]*$/.test(unit)) ||
    /\b(UNK|UNKNOWN|NOT ASSIGNED|PENDING|WITHHELD|NO SITUS|NOT PROVIDED|UNINCORPORATED|TBD|UNASSIGNED|UNAVAILABLE|UNNAMED|EXEMPT|REDACTED|CONFIDENTIAL|NA|VACANT|NONE|NULL|NO ADDRESS|NOT AVAILABLE)\b/.test(
      [name, city, unit].join(' '),
    ) ||
    /\b(APT|UNIT|STE|SUITE)\b/.test(name)
  )
    throw invalidSourceRecord;
  const line = [number, pre, name, suffix, post, qualifier]
  const render = (u) => [...line, u, city, 'FL', zip].filter(Boolean).join(' ')
  if (
    clean(a.FullAddress) !== render(unit) ||
    clean(row.AddressDisplay) !== render(unit ? 'UNIT: ' + unit : '')
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'FL',
    county_name: 'St. Lucie',
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    route_number: null,
  }
}

function date(text) {
  if (text == null) return null
  if (
    typeof text !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(text) ||
    !Number.isFinite(Date.parse(text + 'Z')) ||
    new Date(text + 'Z').toISOString().slice(0, 10) !== text.slice(0, 10)
  )
    throw invalidSourceRecord;
  return text.slice(0, 10)
}

function workType(description) {
  for (const [pattern, type] of [
    [/\bELECTRICAL\b/, 'Electrical'],
    [/\b(MECHANICAL|HVAC)\b/, 'MechanicalHVAC'],
    [/\bPLUMBING\b/, 'Plumbing'],
    [/\bGAS\b/, 'GasInstallation'],
    [/\b(ROOFING|REROOF)\b/, 'Roofing'],
    [/\bFENCE\b/, 'Fencing'],
    [/\bDEMOLITION\b/, 'Demolition'],
    [/\bSOLAR\b/, 'Solar'],
    [/\bSTORM SHUTTERS?\b/, 'ShutterAwning'],
    [/\b(WINDOW|DOOR|STUCCO|PLASTER)\b/, 'ExteriorOpeningsAndFinishes'],
    [/\bMOBILE HOME\b/, 'MobileHomeRV'],
    [/\bNEW SINGLE FAMILY\b/, 'ResidentialConstruction'],
    [/\bSITE WORK\b/, 'SiteDevelopment'],
    [/\bR\/W WORK\b/, 'RightOfWayPermit'],
    [/\bADDITION\b/, 'BuildingAddition'],
    [/\bRESIDENTIAL (NEW|RENOVATION|BUILDING)\b/, 'ResidentialConstruction'],
    [/\bCOMMERCIAL (NEW|RENOVATION|BUILDING)\b/, 'CommercialConstruction'],
  ])
    if (pattern.test(description)) return type
  return null
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [capture] = input.captures.captures
  if (input.captures.captures.length !== 1) throw invalidSourceRecord;
  const request = capture.request,
    query = request.json
  const { Success, Result: r } = JSON.parse(await readCapture(capture.name))
  const row = r?.EntityResults?.[0]
  if (
    !Success ||
    r?.TotalPages !== 1 ||
    r.TotalFound !== 1 ||
    r.PermitsFound !== 1 ||
    r.EntityResults?.length !== 1 ||
    row.ModuleName !== 2 ||
    request.method !== 'POST' ||
    request.headers?.tenantId !== '1' ||
    request.headers?.tenantName !== 'EnerGov_Prod' ||
    request.headers?.['Tyler-TenantUrl'] !== 'home' ||
    request.url !==
      'https://fortpiercefl-energovweb.tylerhost.net/apps/selfservice/api/energov/search/search' ||
    query?.SearchModule !== 1 ||
    query.FilterModule !== 2 ||
    query.ExactMatch !== true ||
    row.CaseNumber !== query.Keyword ||
    !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(row.CaseNumber) ||
    row.CaseId !== input.captures.request_identifier ||
    capture.name !== 'permit-' + row.CaseId ||
    typeof row.MainParcel !== 'string' ||
    !/^\d{15}$/.test(row.MainParcel) ||
    /^0{15}$/.test(row.MainParcel)
  )
    throw invalidSourceRecord;
  const site = address(row)
  const issued = date(row.IssueDate),
    applied = date(row.ApplyDate)
  const completed = date(row.CompleteDate),
    final = date(row.FinalDate),
    closed = date(row.ClosedDate)
  if (
    !issued ||
    (applied && applied > issued) ||
    [completed, final, closed].some((d) => d && d < issued)
  )
    throw Error('Missing or conflicting permit dates')
  const work = clean(row.CaseWorkclass)
  const improvement = {
    permit_number: row.CaseNumber,
    application_received_date: applied,
    permit_issue_date: issued,
    // A permit final date does not establish an approved inspection.
    completion_date: completed,
    permit_close_date: closed,
    improvement_status:
      {
        Issued: 'Permitted',
        Complete: 'Completed',
        Completed: 'Completed',
        Cancelled: 'Cancelled',
        'On Hold': 'OnHold',
      }[row.CaseStatus] ?? null,
    improvement_type: workType(clean(row.CaseType)),
    contractor_type: /\b(ELECTRICAL|MECHANICAL|PLUMBING) SUBCONTRACTOR$/.test(clean(row.CaseType))
      ? 'Specialist'
      : null,
    improvement_action: /^NEW\b/.test(work)
      ? 'New'
      : ({
          'RENOVATION/ALTERATION': 'Alteration',
          ADDITION: 'Addition',
          REPAIR: 'Repair',
          REPLACEMENT: 'Replacement',
          'AC CHANGEOUT': 'Replacement',
          'WINDOW DOOR REPLACEMENT': 'Replacement',
        }[work] ?? null),
  }
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const src = 'source_http_request'
  await writeJson(src, request)
  await link('source_http_request_has_source_document', src, input.capture_documents[capture.name])
  const parcel_identifier = row.MainParcel.replace(
    /^(\d{4})(\d{3})(\d{4})(\d{3})(\d)$/,
    '$1-$2-$3-$4-$5',
  )
  for (const [key, value] of Object.entries({
    parcel: { parcel_identifier },
    property: { parcel_identifier, property_type: 'LandParcel', property_legal_description_text: null },
    normalized_address: site,
    property_improvement: improvement,
    file: { name: 'City of Fort Pierce permit record ' + row.CaseNumber, original_url: request.url },
  })) {
    await writeJson(key, value)
    await link(key + '_has_source_http_request', key, src)
  }
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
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
