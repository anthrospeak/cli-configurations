const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|LN|LANE|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      LANE: 'Ln',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Pierce',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}
// Pierce County Planning and Public Works, PALS Plus via county GIS.
// https://matterhorn.piercecountywa.gov/Disclaimer/PierceCountyGISDataTermsofUse.pdf
const url =
  'https://services2.arcgis.com/1UvBaQ5y1ubjUPmd/arcgis/rest/services/Permits_Pierce_County/FeatureServer/0/query'
const kinds = {
  'Construction Residential': 'ResidentialConstruction',
  'Construction Commercial': 'CommercialConstruction',
  'Site Dev Residential': 'SiteDevelopment',
  'Site Dev Commercial': 'SiteDevelopment',
  'Driveway Residential': 'DrivewayPermit',
  'Residential Fire Sprinkler System': 'FireProtectionSystem',
  Mechanical: 'MechanicalHVAC',
  'Mechanical Commercial': 'MechanicalHVAC',
  Plumbing: 'Plumbing',
  'Plumbing Commercial': 'Plumbing',
}
function date(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ms <= Date.UTC(1900, 0, 1) ||
    ms > Date.now() + 86400000
  )
    throw invalidSourceRecord;
  return new Date(ms).toISOString().slice(0, 10)
}
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'applicationNumber,issuedDate' ||
    !Number.isSafeInteger(row.applicationNumber) ||
    row.applicationNumber <= 0
  )
    throw invalidSourceRecord;
  return date(row.issuedDate)
}
function query(n) {
  return {
    where: ['applicationNumber=' + n],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((x) => x.attributes)
}
function check(data, row) {
  const day = selector(row)
  const rows = records(data),
    a = rows[0]
  if (
    rows.length !== 1 ||
    a.applicationNumber !== row.applicationNumber ||
    a.issuedDate !== row.issuedDate ||
    !Object.hasOwn(kinds, a.applicationType) ||
    typeof a.parcelNumber !== 'string' ||
    !/^(?!0+$)\d{10}$/.test(a.parcelNumber) ||
    a.denialDate != null ||
    a.urlOnlinePermits !==
      'https://pals.piercecountywa.gov/palsonline/permitSearch/permit/departmentStatus?applPermitId=' +
        row.applicationNumber
  )
    throw invalidSourceRecord;
  const site = address(a.siteAddress)
  for (const match of (a.workDescription || '')
    .toUpperCase()
    .matchAll(
      /\b(?:UNIT|APT|STE|SUITE)\s*#?\s+([A-Z]?\d+[A-Z0-9-]*|[A-Z])\b/g,
    )) {
    if (match[1] !== site.unit_identifier)
      throw invalidSourceRecord;
  }
  const applied = a.submittalDate == null ? null : date(a.submittalDate)
  const final = a.finalDate == null ? null : date(a.finalDate)
  if (
    (applied && applied > day) ||
    (final && (final < day || a.applicationStatus !== 'Final'))
  )
    throw Error('Conflicting permit dates')
  return { a, site, day, applied, final }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [cap, ...more] = input.captures.captures
  const m = /^permit-(\d+)-(\d+)$/.exec(cap?.name)
  if (!m || more.length) throw Error('Expected one dated permit capture')
  const row = { applicationNumber: Number(m[1]), issuedDate: Number(m[2]) }
  const req = cap.request,
    q = req?.multiValueQueryString,
    want = query(row.applicationNumber)
  if (
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(want).length ||
    Object.keys(want).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(want[k]),
    )
  )
    throw Error('Conflicting permit request')
  const { a, site, day, applied, final } = check(
    JSON.parse(await readCapture(cap.name)),
    row,
  )
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const src = 'source_http_request',
    permit = 'property_improvement'
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, src)
  }
  await writeJson(src, req)
  await link(
    'source_http_request_has_source_document',
    src,
    input.capture_documents[cap.name],
  )
  await emit('normalized_address', site)
  await emit('parcel', { parcel_identifier: a.parcelNumber })
  let action =
    {
      'New Structure': 'New',
      Remodel: 'Alteration',
      Addition: 'Addition',
      Repair: 'Repair',
      Replacement: 'Replacement',
    }[a.workType] || null
  if (!action || action === 'Alteration') {
    if (/\breplac(?:e|ement|ing)\b/i.test(a.workDescription))
      action = 'Replacement'
  }
  await emit(permit, {
    permit_number: String(a.applicationNumber),
    application_received_date: applied,
    permit_issue_date: day,
    permit_close_date: final,
    completion_date: final,
    contractor_type: null,
    improvement_type: kinds[a.applicationType],
    improvement_action: action,
    improvement_status:
      { Issued: 'Permitted', Final: 'Completed', Cancelled: 'Cancelled' }[
        a.applicationStatus
      ] || null,
  })
  await link('parcel_has_property_improvement', 'parcel', permit)
  await link('property_improvement_has_address', permit, 'normalized_address')
  await emit('file', {
    name: 'Pierce County PALS permit ' + a.applicationNumber,
    original_url: a.urlOnlinePermits,
  })
  await link('property_improvement_has_file', permit, 'file')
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
