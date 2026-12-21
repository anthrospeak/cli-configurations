const url =
  'https://services1.arcgis.com/MZl3VrkZJOk1VhY4/arcgis/rest/services/Building_Permits/FeatureServer/0/query'
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
// The service timestamps are UTC, with America/New_York as its preferred zone.
// Use Eastern calendar boundaries, including the 23 and 25 hour days.
function midnight(day) {
  if (typeof day !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(day) || iso(Date.parse(day)) !== day)
    throw invalidSourceRecord;
  const year = +day.slice(0, 4)
  if (year < 2007) throw invalidSourceRecord;
  const sunday = (month) => {
    const d = Date.UTC(year, month, 1)
    return d + ((7 - new Date(d).getUTCDay()) % 7) * 86400000
  }
  const date = Date.parse(day)
  return date + 3600000 * (date > sunday(2) + 7 * 86400000 && date <= sunday(10) ? 4 : 5)
}
function localDay(ms) {
  if (!Number.isSafeInteger(ms)) throw Error('Invalid permit timestamp')
  const day = iso(ms)
  return ms < midnight(day) ? iso(ms - 86400000) : day
}
function bounds(day) {
  const sql = (ms) =>
    "TIMESTAMP '" + new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + "'"
  return (
    'ISSUEDATE >= ' +
    sql(midnight(day)) +
    ' AND ISSUEDATE < ' +
    sql(midnight(iso(Date.parse(day) + 86400000)))
  )
}
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,permit_id,permit_number' ||
    typeof row.permit_number !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.-]{2,45}$/.test(row.permit_number) ||
    typeof row.permit_id !== 'string' ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.permit_id)
  )
    throw invalidSourceRecord;
  return (
    "PMPERMITID='" +
    row.permit_id +
    "' AND PERMITNUMBER='" +
    row.permit_number +
    "' AND " +
    bounds(row.issued)
  )
}
function key(r) {
  const row = {
    permit_id: r.PMPERMITID,
    permit_number: r.PERMITNUMBER,
    issued: localDay(r.ISSUEDATE),
  }
  selector(row)
  return row
}
function query(where, listing = false) {
  return {
    where: [where],
    outFields: [listing ? 'PMPERMITID,PERMITNUMBER,ISSUEDATE,Confidential' : '*'],
    returnGeometry: ['false'],
    orderByFields: ['OBJECTID ASC'],
    f: ['json'],
  }
}
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
const masked =
  /\b(?:OBOR|CONFIDENTIAL|REDACTED|UNKNOWN|UNK|N\/?A|NONE|NULL|TBD|TBA|UNASSIGNED|NOT KNOWN|ADDRESS UNKNOWN|UNAVAILABLE|NOT AVAILABLE|NOT APPLICABLE|NO ADDRESS|MISSING|NO SITUS|NO NAME|NO SITE|UNDEVELOPED|NONAME|UNDETERMINED|ADDRESS PENDING|NOT LISTED|NO LOCATION|TO BE DETERMINED|NOT DISCLOSED|NO STREET|NO CITY|EXEMPT|PROTECTED|UNDISCLOSED|WITHHELD|MASKED|UNNAMED|VACANT|UNDETERMINED|INVALID|MULTIPLE|PENDING|TEST|UNLISTED|NOT PROVIDED|NOT ASSIGNED|PRIVATE|RESTRICTED|X{2,})\b/
function address(line, unit, city, postal, state = 'FL', site = true) {
  const street = upper(line)
  const m = street.match(
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PARK|SQ|PLZ|ROW|ISLE|CSWY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/,
  )
  const secondary = upper(unit).replace(/^(?:UNIT |APT |SUITE |STE |# ?)/, '')
  const zip = clean(postal).match(/^((?!00000)\d{5})(?:-?(\d{4}))?$/)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^(?:X|ADDRESS|SITE|STREET)$/.test(m[3]) ||
    /\b(?:UNIT|APT|SUITE|STE|N|S|E|W|NE|NW|SE|SW|PO BOX)\b/.test(m[3]) ||
    /\b(?:ST|RD|DR|LN|AVE|CT|TER|BLVD|PKWY|PL) \d/.test(m[3]) ||
    masked.test(upper([street, unit, city].join(' '))) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    !zip ||
    (site && !/^(?:339|341)\d{2}$/.test(zip[1])) ||
    (m[6] && secondary && m[6] !== secondary) ||
    (clean(unit) && !/^[A-Z0-9][A-Z0-9-]*$/.test(secondary)) ||
    /^(?:0+|X+|NONE|NULL|TBD|NA)$/.test(m[6] || secondary)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || secondary || null,
    route_number: null,
    city_name: upper(city),
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    state_code: state,
    country_code: 'US',
    county_name: site ? 'Lee' : undefined,
  }
}
function verify(input, name, expected) {
  const meta = input.captures
  const capture = meta.captures[0],
    request = capture?.request,
    q = request?.multiValueQueryString
  const encode = (v) => encodeURIComponent(v).replaceAll("'", '%27').replaceAll('%20', '+')
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(([k, v]) => k + '=' + encode(v[0]))
      .join('&')
  if (
    meta.captures.length !== 1 ||
    capture.name !== name ||
    request?.method !== 'GET' ||
    request.url !== url ||
    meta.request_identifier != null ||
    meta.sourceUrl !== href ||
    Object.keys(q || {}).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
    )
  )
    throw invalidSourceRecord;
  return request
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const capture = 'permit',
    rows = records(JSON.parse(await readCapture(capture)))
  if (rows.length !== 1) throw invalidSourceRecord;
  const r = rows[0],
    row = key(r),
    request = verify(input, capture, query(selector(row)))
  const id = clean(r.Strap)
  const site = address(r.Site_Address, r.MAIN_SITE_UNITSUITE, r.MAIN_SITE_City, r.MAIN_SITE_Zip)
  if (
    (r.Confidential && !/^(N|NO|0|FALSE)$/i.test(r.Confidential)) ||
    site.city_name !== 'CAPE CORAL' ||
    upper(r.MAIN_SITE_State) !== 'FL' ||
    !/^339\d\d$/.test(site.postal_code) ||
    (clean(r.MAIN_SITE_COUNTY) &&
      !/^(?:PARCEL|LEE(?: COUNTY)?)$/.test(upper(r.MAIN_SITE_COUNTY))) ||
    (clean(r.MAIN_SITE_ADDR1) && upper(r.MAIN_SITE_ADDR1) !== site.street_number) ||
    (clean(r.MAIN_SITE_ADDR2) && upper(r.MAIN_SITE_ADDR2) !== site.street_name) ||
    (clean(r.MAIN_SITE_ADDR3) && !/^(?:PARCEL|ADDRESS)$/.test(upper(r.MAIN_SITE_ADDR3))) ||
    (id && !/^(?:0[1-9]|[12]\d|3[0-6])\d{4}[A-Z0-9]{11}$/.test(id))
  )
    throw invalidSourceRecord;

  const declared = [
    ...upper(r.TypeOfWork).matchAll(/\b(?:APARTMENT|APT|SUITE|STE) #?([A-Z0-9-]*\d[A-Z0-9-]*)\b/g),
  ]
  if (declared.some((m) => m[1] !== site.unit_identifier)) throw invalidSourceRecord;

  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[capture],
  )
  await emit('normalized_address', site)
  const original_url = input.captures.sourceUrl.replaceAll('*', '%2A')
  const work = upper(r.Work_Class),
    category = upper(r.Permit_Type),
    detail = upper(r.TypeOfWork)
  function classification() {
    const patterns = [
      [/A\/C CHANGE OUT|MECHANICAL|HVAC/, 'MechanicalHVAC'],
      [/ELECTRIC/, 'Electrical'],
      [/PLUMBING\/GAS/, null],
      [/PLUMBING|BACKFLOW/, 'Plumbing'],
      [/RE-?ROOF|ROOFING/, 'Roofing'],
      [/FENCE \/ SCREEN/, null],
      [/FENCE/, 'Fencing'],
      [/SCREEN ENCLOSURE/, 'ScreenEnclosure'],
      [/SHUTTERS? OR AWNING/, 'ShutterAwning'],
      [/WINDOW|DOOR/, 'ExteriorOpeningsAndFinishes'],
      [/MARINE IMPROVEMENT|SEAWALL/, 'DockAndShore'],
      [/POOL|SPA\b/, 'PoolSpaInstallation'],
      [/DRIVEWAY/, 'DrivewayPermit'],
      [/RIGHT OF WAY/, 'RightOfWayPermit'],
      [/CONNECTION RESIDENTIAL/, 'UtilitiesConnection'],
      [/FIRE ALARM|FIRE SPRINKLER/, 'FireProtectionSystem'],
      [/RV PERMIT/, 'MobileHomeRV'],
      [/RESIDENTIAL CONSTRUCTION|SINGLE FAMILY/, 'ResidentialConstruction'],
      [/CONSTRUCTION COMMERCIAL|COMMERCIAL CONSTRUCTION/, 'CommercialConstruction'],
      [/SOLAR/, 'Solar'],
      [/DEMOLITION/, 'Demolition'],
      [/SHED|REMODEL|BUILDING SIGN/, 'GeneralBuilding'],
    ]
    for (const [pattern, type] of patterns) if (pattern.test(work)) return type
    return (
      {
        'BUILDING COMMERCIAL': 'CommercialConstruction',
        'BUILDING RESIDENTIAL': 'ResidentialConstruction',
        'RESIDENTIAL CONSTRUCTION': 'ResidentialConstruction',
        'POOL/WATER FEATURE': 'PoolSpaInstallation',
        'MARINE IMPROVEMENT': 'DockAndShore',
      }[category] || null
    )
  }
  const action = /\bNEW\b/.test(detail)
    ? 'New'
    : /\bREPLAC(E|EMENT)\b/.test(detail)
      ? 'Replacement'
      : /\bREPAIR\b/.test(detail)
        ? 'Repair'
        : /\b(?:RENOVATION|REMODEL)\b/.test(detail)
          ? 'Alteration'
          : /CHANGE OUT|RE-ROOF|RE-PIPE/.test(work)
            ? 'Replacement'
            : /NEW FENCE/.test(work)
              ? 'New'
              : /REMODEL/.test(work)
                ? 'Alteration'
                : /DEMOLITION/.test(work)
                  ? 'Remove'
                  : null
  // FINALIZEDATE is a date field published at UTC midnight. Issue and inspection times are instants.
  const received = r.APPLYDATE == null ? null : localDay(r.APPLYDATE)
  const closed =
    r.FINALIZEDATE == null
      ? null
      : r.FINALIZEDATE % 86400000 === 0
        ? iso(r.FINALIZEDATE)
        : localDay(r.FINALIZEDATE)
  const inspected = r.LASTINSPECTIONDATE == null ? null : localDay(r.LASTINSPECTIONDATE)
  if (
    (received && received > row.issued) ||
    (closed && closed < row.issued) ||
    (received && inspected && inspected < received)
  )
    throw invalidSourceRecord;
  const status =
    {
      ISSUED: 'Permitted',
      FINALIZED: 'Completed',
      CLOSED: closed ? 'Completed' : null,
      VOID: 'Cancelled',
      CANCELLED: 'Cancelled',
      CANCELED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[upper(r.STATUS)] || null
  await emit('property_improvement', {
    permit_number: row.permit_number,
    permit_issue_date: row.issued,
    permit_close_date: closed,
    application_received_date: received,
    improvement_action: action,
    improvement_type: classification(),
    improvement_status: status,
    contractor_type: null,
    completion_date: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (id) {
    await emit('parcel', { parcel_identifier: id })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await emit('property', {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: null,
      zoning: clean(r.Zoning) || undefined,
    })
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }
  const company = clean(r.company_name)
  if (
    upper(r.contact_type) === 'BUILDING CONTRACTOR' &&
    clean(r.iscompany) === '1' &&
    company &&
    !masked.test(upper(company))
  ) {
    await emit('company', { name: company, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
    // Only split uncomplicated first [initial] last forms in the contractor contact.
    const contact = upper(r.contractor)
    const m = contact.match(/^([A-Z]{2,}) (?:([A-Z]) )?([A-Z]{2,})$/)
    if (
      m &&
      !masked.test(contact) &&
      !/\b(?:INC|LLC|OWNER|CORP|BUILDERS|CONSTRUCTION|SERVICES|COMPANY|ELECTRIC|PLUMBING|ROOFING|JR|SR|II|III)\b/.test(
        contact,
      ) &&
      contact !== upper(company)
    ) {
      const title = (x) => x[0] + x.slice(1).toLowerCase()
      await emit('person', {
        first_name: title(m[1]),
        middle_name: m[2] || null,
        last_name: title(m[3]),
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      })
      await link('contractor_has_person', 'company', 'person')
    }
  }
  if (inspected) {
    await emit('inspection', { permit_number: row.permit_number, completed_date: inspected })
    await link('property_improvement_has_inspection', 'property_improvement', 'inspection')
  }
  // Valuation is not a permit fee. A last inspection is not proof of final approval.
  const name = [r.PERMITNUMBER, r.Permit_Type, r.Work_Class, r.TypeOfWork, r.STATUS]
    .map(clean)
    .filter(Boolean)
    .join(' - ')
  await emit('file', { name, original_url, document_type: 'BuildingPermit' })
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
