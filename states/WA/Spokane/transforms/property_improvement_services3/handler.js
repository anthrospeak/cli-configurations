// Spokane County Building and Planning Permits — https://www.arcgis.com/home/item.html?id=8a6cc9d4d6b042b7b5b985c005a45656
const url =
  'https://services3.arcgis.com/WlYQgAChrqj0tuQi/arcgis/rest/services/Spokane_County_Building_and_Planning_Permits/FeatureServer/0/query'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const parcelPattern = /^(?!00000\.0000$)\d{5}\.\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  return id
}
function site(street, city, zip, sub) {
  if ([street, city, zip, sub].some((v) => v != null && typeof v !== 'string'))
    throw invalidSourceRecord;
  const line = clean(street).toUpperCase(),
    town = clean(city).toUpperCase(),
    postal = clean(zip)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|PASS|PT|SQ|ALY|VW|CV|WALK|RDG|HL)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE |SPC )([A-Z0-9-]+))?$/.exec(
      line,
    )
  const other = clean(sub)
    .toUpperCase()
    .replace(/^(?:# ?|UNIT |APT |STE |SUITE |SPC )/, '')
  const unit = m?.[6] || other
  if (
    !m ||
    /^9{4,}$/.test(m[1]) ||
    /\b(?:BLDG|LOT|UNDETERMINED|ADDRESS UNKNOWN|NOT ASSIGNED|NO STREET|UNADDRESSED|UNDEFINED)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|APT|UNIT|SUITE|STE|SPC|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|N A|UNK|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNNAMED|UNNUMBERED|NO NAME|MULTIPLE|VACANT|WITHHELD|REDACTED|INVALID|XXX+|PENDING)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    (other && other !== unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (town && !/^[A-Z][A-Z '.-]*$/.test(town)) ||
    (postal && !/^99\d{3}(?:-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Spokane',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
    route_number: null,
  }
}

const dateField = 'Issued_Date'
const kinds = {
  'Residential Dwelling - New Construction': 'ResidentialConstruction',
  'Mechanical - Residential': 'MechanicalHVAC',
  'Mechanical - Commercial': 'MechanicalHVAC',
  'Residential - Roofing, Siding, Windows': 'ExteriorOpeningsAndFinishes',
  'Residential Deck': 'ResidentialConstruction',
  'Grading - Commercial': 'SiteDevelopment',
  'Fire - Alarm/Sprinkler System - Alteration': 'FireProtectionSystem',
  'Plumbing - Commercial': 'Plumbing',
  'Plumbing - Residential': 'Plumbing',
}
function details(a, date) {
  if (
    a.Jurisdiction !== 'Spokane County' ||
    a.Permit_Year !== Number(date.slice(0, 4)) ||
    a.Permit_Month !== Number(date.slice(5, 7)) ||
    !Object.hasOwn(a, 'Site_Zip') ||
    !Object.hasOwn(a, 'Final_Date')
  )
    throw invalidSourceRecord;
  const final = a.Final_Date ? day(a.Final_Date) : null
  if (final ? final < date || a.Status !== 'FINAL' : a.Status !== 'ISSUED')
    throw invalidSourceRecord;
  const description = a.Project_Description
  let kind = kinds[a.Permit_Type]
  if (
    kind === 'ExteriorOpeningsAndFinishes' &&
    /\broof(?:ing)?\b/i.test(description)
  )
    kind = 'Roofing'
  if (
    kind === 'MechanicalHVAC' &&
    /\bGAS\b/i.test(description) &&
    /\b(HWT|WATER HEATER)\b/i.test(description)
  )
    kind = 'GasInstallation'
  let action = null
  if (/\b(?:REPLAC(?:E|ING|EMENT)|TEAR OFF|RE-?ROOF)\b/i.test(description))
    action = 'Replacement'
  else if (
    /New Construction/.test(a.Permit_Type) ||
    /^BUILD NEW\b/i.test(description)
  )
    action = 'New'
  else if (/Alteration/.test(a.Permit_Type)) action = 'Alteration'
  return {
    description,
    address: site(a.Site_Address, null, a.Site_Zip),
    kind,
    action,
    issue: date,
    final,
  }
}

function day(d) {
  if (
    typeof d !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    d < '1901-01-01' ||
    !Number.isFinite(Date.parse(d)) ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw invalidSourceRecord;
  return d
}
function selector(row) {
  if (
    !row ||
    Array.isArray(row) ||
    Object.keys(row).sort().join() !==
      [dateField, 'OBJECTID', 'Permit_Number'].sort().join() ||
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID < 1 ||
    typeof row.Permit_Number !== 'string' ||
    !/^(?=[A-Z0-9-]*[0-9])[A-Z0-9][A-Z0-9-]{3,39}$/.test(row.Permit_Number)
  )
    throw invalidSourceRecord;
  return day(row[dateField])
}
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((x) => x.attributes)
}
function query(row) {
  return {
    where: ['OBJECTID=' + row.OBJECTID],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function parse(data, row) {
  const date = selector(row),
    rows = records(data),
    a = rows[0]
  if (
    rows.length !== 1 ||
    !a ||
    Object.keys(row).some((k) => row[k] !== a[k]) ||
    !Object.hasOwn(kinds, a.Permit_Type)
  )
    throw invalidSourceRecord;
  const parcel = validId(a.Parcel_Number)
  const result = details(a, date)
  for (const m of clean(result.description)
    .toUpperCase()
    .matchAll(
      /\b(?:UNIT|STE|SUITE|APT)\s*#?\s+([A-Z]?\d+[A-Z0-9-]*|[A-Z])\b/g,
    )) {
    if (m[1] !== result.address.unit_identifier) throw invalidSourceRecord;
  }
  return { parcel, ...result }
}
const credit = 'Avista Corporation'

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [cap, ...extra] = input.captures.captures
  const m = /^permit-([1-9]\d*)-(\d{4}-\d\d-\d\d)-([a-z0-9-]+)$/.exec(cap?.name)
  if (!m || extra.length) throw Error('Expected one permit capture')
  const row = {
    OBJECTID: Number(m[1]),
    [dateField]: m[2],
    Permit_Number: m[3].toUpperCase(),
  }
  const req = cap.request,
    q = req?.multiValueQueryString,
    want = query(row)
  if (
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(want).length ||
    Object.keys(want).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(want[k]),
    ) ||
    input.captures.sourceUrl !==
      url +
        '?where=OBJECTID%3D' +
        m[1] +
        '&outFields=*&returnGeometry=false&f=json'
  )
    throw invalidSourceRecord;
  const { parcel, address, kind, action, issue, final } = parse(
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
  await emit('normalized_address', address)
  await emit('parcel', { parcel_identifier: parcel })
  await emit(permit, {
    permit_number: row.Permit_Number,
    permit_issue_date: issue,
    permit_close_date: final,
    completion_date: null,
    contractor_type: null,
    improvement_type: kind,
    improvement_action: action,
    improvement_status: final ? 'Completed' : 'Permitted',
  })
  await link('parcel_has_property_improvement', 'parcel', permit)
  await link('property_improvement_has_address', permit, 'normalized_address')
  await emit('file', {
    name: credit + ' permit ' + row.Permit_Number,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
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
