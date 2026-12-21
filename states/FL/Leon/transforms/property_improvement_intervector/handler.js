const layer =
  'https://intervector.leoncountyfl.gov/intervector/rest/services/MapServices/TLC_OverlayPermitsActive_D_WM/MapServer/0/query'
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
    "IssuedDate >= DATE '" + date + "' AND IssuedDate < DATE '" + day(Date.parse(date) + 86400000) + "'"
  )
}
function selector(row) {
  if (
    !row ||
    Array.isArray(row) ||
    Object.keys(row).length !== 3 ||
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
    " AND PermitNum='" +
    row.permit_number +
    "' AND " +
    issueRange(row.issued)
  )
}
function key(r) {
  if (!['Leon County', 'City of Tallahassee'].includes(r.Jurisdiction) || r.Jurisdiction !== r.Publisher)
    throw invalidSourceRecord;
  if (!Number.isSafeInteger(r.OBJECTID)) throw Error('Missing object ID')
  const row = { object_id: String(r.OBJECTID), permit_number: r.PermitNum, issued: day(r.IssuedDate) }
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
function address(line, extra, city, postal, state) {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/, (?=(?:UNIT|STE|SUITE|APT|#)\b)/, ' ')
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|X+|TEST)$/.test(m[6] || unit || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|X+|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|X+|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    state !== 'FL' ||
    (clean(postal) && !/^323\d{2}$/.test(clean(postal))) ||
    (clean(extra) && !unit) ||
    (m[6] && unit && m[6] !== unit)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal) || null,
    county_name: 'Leon',
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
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
  const expectedURL =
    layer +
    '?' +
    Object.entries(expected)
      .map(
        ([key, [value]]) =>
          key + '=' + encodeURIComponent(value).replaceAll("'", '%27').replaceAll('%20', '+'),
      )
      .join('&')
  if (input.captures.sourceUrl !== expectedURL || input.captures.request_identifier != null)
    throw invalidSourceRecord;
  const site = address(
    r.OriginalAddress1,
    r.OriginalAddress2,
    r.OriginalCity,
    r.OriginalZip,
    r.OriginalState,
  )
  const id = r.PIN
  if (typeof id !== 'string' || !/^(?!0+$)\d{6}[ A-Z0-9]{6}[A-Z0-9]$/.test(id))
    throw invalidSourceRecord;
  const county = r.Jurisdiction === 'Leon County'
  const url = county
    ? 'https://tlcpermits.org/PermitHistory/Permits/searchpermitnumber?PermitNum=' + r.PermitNum
    : 'https://cwpll.talgov.com/TallahasseePortal/PermitInfo/Index?userName=&password=&location=' + id
  if (clean(r.Link) && r.Link !== url) throw Error('Conflicting permit link')
  const description = upper(r.Description)
  for (const match of description.matchAll(
    /\b(?:APARTMENT|APT|SUITE|STE|UNIT)\s+#?([A-Z0-9-]*\d[A-Z0-9-]*)\b/g,
  ))
    if (match[1] !== site.unit_identifier) throw invalidSourceRecord;
  const received = r.AppliedDate == null ? null : day(r.AppliedDate)
  const completed = r.CompletedDate == null ? null : day(r.CompletedDate)
  if ((received && received > row.issued) || (completed && completed < row.issued))
    throw invalidSourceRecord;
  const status = upper(r.StatusCurrent)
  const mapped = upper(r.StatusCurrentMapped)
  if (/CANCEL|VOID|DENIED|WITHDRAW|REVOK/.test(status + ' ' + mapped) || !status)
    throw Error('Inactive permit')
  if (status === 'ISSUED' && !['ISSUE', 'PERMIT ISSUED', 'ISSUED'].includes(mapped))
    throw invalidSourceRecord;
  const hold = /HOLD/.test(status + ' ' + mapped)
  const final = /FINALED|COMPLETE|CERTIFICATE OF COMPLETION/.test(status)
  if (completed && !final) throw Error('Conflicting completion status')
  const trade = upper(r.ContractorTradeMapped)
  const category = upper([r.PermitTypeDesc, r.PermitType, r.PermitClassMapped].join(' '))
  const type = /SWIMMING POOL/.test(category)
    ? 'PoolSpaInstallation'
    : /MANUFACTURED HOME|MOBILE HOME/.test(category)
      ? 'MobileHomeRV'
      : /RESIDENTIAL/.test(category)
        ? 'ResidentialConstruction'
        : /COMMERCIAL/.test(category)
          ? 'CommercialConstruction'
          : 'GeneralBuilding'
  const action = /\bREPLAC(?:E|ING|EMENT)\b/.test(description)
    ? 'Replacement'
    : { NEW: 'New', ALTERATION: 'Alteration', ADDITION: 'Addition', REPAIR: 'Repair' }[
        upper(r.PermitTypeMapped)
      ] || null
  if (r.Fee != null && (!Number.isFinite(r.Fee) || r.Fee < 0)) throw Error('Invalid permit fee')
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', site)
  const improvement = 'property_improvement'
  await emit(improvement, {
    permit_number: r.PermitNum,
    improvement_type: type,
    improvement_action: action,
    improvement_status: hold ? 'OnHold' : final ? 'Completed' : status === 'ISSUED' ? 'Permitted' : null,
    contractor_type:
      trade === 'GENERAL'
        ? 'GeneralContractor'
        : ['POOL', 'MOBILE HOME'].includes(trade)
          ? 'Specialist'
          : null,
    application_received_date: received,
    permit_issue_date: row.issued,
    completion_date: completed,
    fee: r.Fee == null ? undefined : Math.round(r.Fee * 100) / 100,
  })
  await link('property_improvement_has_address', improvement, 'normalized_address')
  await emit('parcel', { parcel_identifier: id })
  await link('parcel_has_property_improvement', 'parcel', improvement)
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await link('property_has_property_improvement', 'property', improvement)
  // City links are parcel searches. Keep the permit-level service request as the file URL.
  await emit('file', {
    name: [r.PermitNum, r.PermitTypeDesc, r.PermitType, r.StatusCurrent].filter(Boolean).join(' - '),
    original_url: county && r.Link ? url : input.captures.sourceUrl.replaceAll('*', '%2A'),
    document_type: 'BuildingPermit',
  })
  await link('property_improvement_has_file', improvement, 'file')
  const name = clean(r.ContractorCompanyName)
  if (
    !name ||
    /\b(?:OWNER|REDACTED|UNKNOWN|EXEMPT|NONE|WITHHELD)\b/i.test(name) ||
    !/\b(?:LLC|INC|BUILDERS|CONSTRUCTION|SERVICES|CORP|CO|COMPANY|MOVERS)\b/i.test(name)
  )
    return
  const company = name
  await emit('company', { name: company, sunbiz_document_number: null })
  await link('property_improvement_has_contractor', improvement, 'company')
  const license = clean(r.ContractorLicenseNum)
  if (license && clean(r.ContractorStateLic) && !['FL', license].includes(clean(r.ContractorStateLic)))
    throw Error('Conflicting contractor license')
  if (/^[A-Z]+\/?\d{4,}$/.test(license)) {
    await emit('license', {
      license_identifier: license,
      license_issuing_state_code: r.ContractorStateLic === 'FL' ? 'FL' : undefined,
    })
    await link('contractor_has_license', 'company', 'license')
  }
  const full = upper(r.ContractorFullName)
  const person = county
    ? /^([A-Z]{2,}) ([A-Z]{2,})$/.exec(full)
    : /^([A-Z]{2,}), ([A-Z]{2,})(?: ([A-Z]+))?$/.exec(full)
  if (person && !/\b(OWNER|UNKNOWN|NONE|LLC|INC|EXEMPT|REDACTED|JR|SR|III)\b/.test(full)) {
    const title = (s) => s[0] + s.slice(1).toLowerCase()
    await emit('person', {
      first_name: title(person[county ? 1 : 2]),
      last_name: title(person[county ? 2 : 1]),
      middle_name: person[3] ? title(person[3]) : null,
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    })
    await link('contractor_has_person', 'company', 'person')
  }
  const email = clean(r.ContractorEmail),
    phone = clean(r.ContractorPhone).replace(/\D/g, '')
  const email_address = /^[^\s@,;]+@[^\s@,;]+\.[a-z]+$/i.test(email) ? email : null
  const phone_number = /^[2-9]\d{9}$/.test(phone) ? '+1' + phone : null
  if (email_address || phone_number) {
    await emit('communication', { email_address, phone_number })
    await link('company_has_communication', 'company', 'communication')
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
