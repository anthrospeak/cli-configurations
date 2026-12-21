const layer =
  'https://services1.arcgis.com/MiBZ4u97DWldovjI/arcgis/rest/services/BuildingPermitsCS/FeatureServer/0/query'
const isDay = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid permit date')
  return new Date(ms).toISOString().slice(0, 10)
}
function issueRange(date) {
  if (!isDay(date)) throw invalidSourceRecord;
  return (
    "IssueDate >= DATE '" +
    date +
    "' AND IssueDate < DATE '" +
    day(Date.parse(date) + 86400000) +
    "'"
  )
}
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,object_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.-]{2,40}$/.test(row.permit_number)
  )
    throw invalidSourceRecord;
  return (
    'OBJECTID=' +
    row.object_id +
    " AND Permit='" +
    row.permit_number +
    "' AND " +
    issueRange(row.issued)
  )
}
function key(r) {
  if (!Number.isSafeInteger(r.OBJECTID)) throw Error('Missing object ID')
  const row = { object_id: String(r.OBJECTID), permit_number: r.Permit, issued: day(r.IssueDate) }
  selector(row)
  return row
}
const query = (where) => ({
  where: [where],
  outFields: ['*'],
  returnGeometry: ['false'],
  orderByFields: ['OBJECTID ASC'],
  f: ['json'],
})
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line) {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
      )
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN)$/.test(m[6] || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NOT KNOWN|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper(line),
    ) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    placeholder.test(upper(line))
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || null,
    route_number: road ? road[5] : null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Alachua',
    state_code: 'FL',
    country_code: 'US',
  }
}
function classification(r) {
  const type = {
    'BUILDING PERMIT': 'GeneralBuilding',
    'CONSTRUCTION PERMIT': 'GeneralBuilding',
    'FIRE PERMIT': 'FireProtectionSystem',
    'GAS PERMIT': 'GasInstallation',
    'ELECTRICAL PERMIT': 'Electrical',
    'ROOFING PERMIT': 'Roofing',
    'PLUMBING PERMIT': 'Plumbing',
    'MECHANICAL PERMIT': 'MechanicalHVAC',
    'TREE REMOVAL PERMIT': 'VegetationRemoval',
    'DEMOLITION PERMIT': 'Demolition',
    'RIGHT-OF-WAY USE PERMIT': 'RightOfWayPermit',
    'RIGHT-OF-WAY CONNECTION': 'RightOfWayPermit',
    'POOL PERMIT': 'PoolSpaInstallation',
    'SOLAR PERMIT': 'Solar',
    'FENCE PERMIT': 'Fencing',
  }[upper(r.Permit_Type)]
  const sub = upper(r.Sub_Type)
  if (!type) return null
  if (type === 'GeneralBuilding') {
    if (/^(WINDOWS|DOORS|WINDOWS AND DOORS)$/.test(sub)) return 'ExteriorOpeningsAndFinishes'
    if (sub === 'ADDITION') return 'BuildingAddition'
    if (sub === 'SOLAR') return 'Solar'
  }
  return type
}
function action(r, type) {
  if (type === 'Demolition' || type === 'VegetationRemoval') return 'Remove'
  const sub = upper(r.Sub_Type)
  if (sub === 'NEW CONSTRUCTION') return 'New'
  if (sub === 'RENOVATION/CONVERSION') return 'Alteration'
  if (sub === 'ADDITION') return 'Addition'
  const description = upper(r.WorkDescription)
  if (/\b(REPLACEMENT|CHANGE[ -]?OUT|LIKE FOR LIKE|RE[ -]?ROOF)\b/.test(description))
    return 'Replacement'
  if (sub === 'REPAIR') return 'Repair'
  return null
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const records = rows(JSON.parse(await readCapture('permit')))
  const captures = input.captures.captures
  if (records.length !== 1 || captures.length !== 1 || captures[0].name !== 'permit')
    throw invalidSourceRecord;
  const r = records[0],
    row = key(r),
    expected = query(selector(row))
  const request = captures[0].request,
    q = request?.multiValueQueryString
  if (
    request?.method !== 'GET' ||
    request.url !== layer ||
    Object.keys(q || {}).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
    )
  )
    throw Error('Permit request mismatch')
  // FULLADDR is the published site. ADDR_NBR is a GIS key, not a street number.
  const site = address(r.FULLADDR)
  const units = [
    ...upper(r.WorkDescription).matchAll(
      /\b(?:APT|APARTMENT|SUITE|STE)\.?\s+(?:#\s*)?([A-Z0-9-]*\d[A-Z0-9-]*)\b/g,
    ),
  ]
  if (units.some((m) => m[1] !== site.unit_identifier))
    throw invalidSourceRecord;
  const id = clean(r.Parcel)
  if (id && (!/^\d{5}-\d{3}-\d{3}$/.test(id) || id === '00000-000-000'))
    throw invalidSourceRecord;
  const received = r.ApplicationDate == null ? null : day(r.ApplicationDate)
  const closed = r.CloseDate == null ? null : day(r.CloseDate)
  const inspection = r.LastInspectionDate == null ? null : day(r.LastInspectionDate)
  if (
    (received && received > row.issued) ||
    (closed && closed < row.issued) ||
    (inspection && received && inspection < received)
  )
    throw invalidSourceRecord;
  const status =
    {
      ISSUED: 'Permitted',
      FINALED: 'Completed',
      CANCELLED: 'Cancelled',
      CANCELED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[upper(r.Status)] || null
  const type = classification(r)
  const item = {
    permit_number: row.permit_number,
    improvement_type: type,
    improvement_status: status,
    improvement_action: action(r, type),
    contractor_type: null,
    application_received_date: received,
    permit_issue_date: row.issued,
    permit_close_date: closed,
    completion_date: null,
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', site)
  await emit('property_improvement', item)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (id) {
    await emit('parcel', { parcel_identifier: id })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await emit('property', {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: null,
      subdivision: clean(r.Subdivision) || undefined,
    })
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }
  const contractor = clean(r.LicensedContractorName)
  if (
    contractor &&
    (/\b(?:INC|LLC|CORP|LTD|CORPORATION|COMPANY|LP)\.?$/i.test(contractor) ||
      /\b(?:SUPERCENTER|ELECTRIC|PLUMBING|ROOFING|SERVICES|CONSTRUCTION)\b/i.test(contractor))
  ) {
    await emit('company', { name: contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
  }
  // Last inspection does not establish approval, even when its type contains "Final".
  if (inspection) {
    await emit('inspection', { permit_number: r.Permit, completed_date: inspection })
    await link('property_improvement_has_inspection', 'property_improvement', 'inspection')
  }
  const publicLink = clean(r.CSpublicLink)
  if (
    publicLink &&
    publicLink !==
      'https://www.citizenserve.com/Portal/PortalController?Action=showPermitDetails&permitNumber=' +
        r.Permit +
        '&installationID=318'
  )
    throw invalidSourceRecord;
  await emit('file', {
    name: [r.Permit_Type, r.Permit, r.Sub_Type, r.Status, r.File_].filter(Boolean).join(' - '),
    original_url: publicLink || input.captures.sourceUrl.replaceAll('*', '%2A'),
    document_type: upper(r.Permit_Type) === 'BUILDING PERMIT' ? 'BuildingPermit' : undefined,
  })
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
