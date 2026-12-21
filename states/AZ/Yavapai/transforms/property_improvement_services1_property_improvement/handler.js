const base =
  'https://services1.arcgis.com/BajuNXbtZNiBKFkx/arcgis/rest/services/Residential_and_Commercial_Permits_WFL1/FeatureServer/'
function date(text) {
  if (!text) return null
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(text)
  if (!m) throw Error('Invalid permit date')
  const v = m[3] + '-' + m[1] + '-' + m[2]
  if (new Date(v).toISOString().slice(0, 10) !== v) throw invalidSourceRecord;
  return v
}
function situs(value) {
  const m =
    /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+?) (DR|DRIVE|RD|ROAD|TRL|TRAIL|AVE|AVENUE|ST|STREET|BLVD|WAY|LN|LANE|LOOP|CT|CIR|PL|PKWY|TER|HWY|PASS|RUN)(?: ([NS][EW]?|[EW]))?(?: (?:# ?|(?:UNIT|APT|SUITE|STE|SPACE) #?)([A-Z0-9-]+))?$/.exec(
      String(value || '')
        .trim()
        .toUpperCase()
        .replace(/\s+/g, ' '),
    )
  if (
    !m ||
    /\b(?:TBD|UNKNOWN|UNASSIGNED|NONE|UNIT|APT|SUITE|SPACE|BLDG|UNDESIGNATED|UNNAMED)\b/.test(m[3]) ||
    !/[A-Z0-9]/.test(m[3]) ||
    /^(NONE|UNKNOWN|TBD)$/.test(m[6])
  )
    throw invalidSourceRecord;
  const suffix =
    { DRIVE: 'Dr', ROAD: 'Rd', TRAIL: 'Trl', AVENUE: 'Ave', STREET: 'St', LANE: 'Ln' }[m[4]] ||
    m[4][0] + m[4].slice(1).toLowerCase()
  return {
    country_code: 'US',
    state_code: 'AZ',
    county_name: 'Yavapai',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
  }
}
function classification(a) {
  const type = a.PermitType + ' ' + a.SubType
  const description = a.Project_Description || ''
  if (/Fences/i.test(type)) return 'Fencing'
  if (/Grading/i.test(type)) return 'SiteDevelopment'
  if (/Waste Water|Septic/i.test(type)) return 'Plumbing'
  if (/Demolition/i.test(type)) return 'Demolition'
  if (/Solar/i.test(type + ' ' + description)) return 'Solar'
  if (/Pool|Spa\b/i.test(type)) return 'PoolSpaInstallation'
  if (/Electrical/i.test(type)) return 'Electrical'
  if (/Re-?roof/i.test(type + ' ' + description)) return 'Roofing'
  if (/Zoning Clearance/i.test(type)) return 'AdministrativeApproval'
  if (/\bADDITION\b/i.test(description)) return 'BuildingAddition'
  if (/Residential Building/i.test(type)) return 'ResidentialConstruction'
  if (/Commercial Building/i.test(type)) return 'CommercialConstruction'
  if (/Building/i.test(type)) return 'GeneralBuilding'
  return null
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const layer = ['0', '1'].find((x) => request?.url === base + x + '/query')
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    !layer ||
    request.method !== 'GET' ||
    !q ||
    Object.keys(q).length !== 4 ||
    q.objectIds.length !== 1 ||
    q.outFields.join() !== '*' ||
    q.f.join() !== 'json' ||
    q.returnGeometry.join() !== 'false'
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('permit'))
  const a = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    !a ||
    data.features.length !== 1 ||
    String(a.OBJECTID) !== q.objectIds[0] ||
    !/^[A-Z0-9]+-\d+$/.test(a.Permit_) ||
    a.Type !== ['Commercial', 'Residential'][Number(layer)]
  )
    throw invalidSourceRecord;
  const issue = date(a.IssueDate)
  const applied = date(a.ApplicationDate)
  if (!issue || (applied && applied > issue)) throw Error('Conflicting permit dates')
  const id = a.Parcel_Number?.replace(/-/g, '')
  if (
    !/^\d{8}[A-Z]?$/.test(id) ||
    id !== a.PARNUMASR ||
    id !== a.PARLABEL?.replace(/-/g, '') ||
    [...(a.Project_Description || '').matchAll(/\b\d{3}-\d{2}-\d{3}[A-Z]?\b/gi)].some(
      (m) => m[0].replace(/-/g, '').toUpperCase() !== id,
    )
  )
    throw invalidSourceRecord;
  const address = situs(a.Address)
  const units = [
    ...(a.Project_Description || '').matchAll(
      /\b(?:UNIT|SUITE|APT|STE)\s*#?\s*([A-Z]?\d+[A-Z0-9-]*)\b/gi,
    ),
  ]
  if (units.some((match) => match[1].toUpperCase() !== address.unit_identifier))
    throw invalidSourceRecord;
  const status =
    { Issued: 'Permitted', Closed: 'Completed', Finaled: 'Completed', Cancelled: 'Cancelled' }[
      a.Status
    ] || null
  const description = a.Project_Description || ''
  const action = /REPLACEMENT|REPLACE\b/i.test(description)
    ? 'Replacement'
    : /\bADDITION\b/i.test(description)
      ? 'Addition'
      : /\bREPAIR\b/i.test(description)
        ? 'Repair'
        : /^New /i.test(a.SubType) || /\bNEW\b/i.test(description)
          ? 'New'
          : /REMODEL|ALTERATION/i.test(description)
            ? 'Alteration'
            : null
  const permit = {
    permit_number: a.Permit_,
    improvement_type: classification(a),
    improvement_status: status,
    improvement_action: action,
    application_received_date: applied,
    permit_issue_date: issue,
    completion_date: null,
    contractor_type: null,
  }
  if (
    /OWNER BUILDER|OWNER-BUILDER/i.test(a.contractor || '') ||
    (!a.contractor?.trim() &&
      /\b(?:INSTALLED|ALL DONE|BUILT) BY (?:THE )?(?:CURRENT )?OWNER\b/i.test(description))
  )
    permit.is_owner_builder = true
  if (/DUE TO FIRE|FIRE DAMAGE/i.test(description)) permit.is_disaster_recovery = true
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function entity(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await entity('normalized_address', address)
  await entity('parcel', { parcel_identifier: id })
  await entity('property_improvement', permit)
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  const business =
    /^([A-Z0-9 .,&'-]+?\b(?:LLC|INC\.?|CORP\.?|CORPORATION|LTD\.?|COMPANY))(?:\s+-(?:\s+[^-]+)?)?$/i.exec(
      a.contractor?.trim(),
    )
  const trade =
    /^([A-Z0-9 .,&'-]+?\b(?:Fence|Builders|Construction|Signs|Electric|Plumbing|Contracting)) - [A-Z][A-Za-z .'-]+$/i.exec(
      a.contractor?.trim(),
    )
  if (business || trade) {
    await entity('company', { name: (business || trade)[1], sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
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
