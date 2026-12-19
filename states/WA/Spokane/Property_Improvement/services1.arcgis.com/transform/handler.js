// SRTC Building Permit Database — https://www.arcgis.com/home/item.html?id=609b7e7f445743a482cadceaeb1e0d9a
const url =
  'https://services1.arcgis.com/Ub7Rr4y0UspW2NcJ/arcgis/rest/services/SRTC_Building_Permit_Database/FeatureServer/110/query'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const parcelPattern = /^(?!00000\.0000$)\d{5}\.\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw Error('Invalid Spokane parcel')
  return id
}
function site(street, city, zip, sub) {
  if ([street, city, zip, sub].some((v) => v != null && typeof v !== 'string'))
    throw Error('Invalid site fields')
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
    throw Error('Missing or ambiguous Spokane site')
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

const dateField = 'Final_Date'
const kinds = {
  '101 - Single-Family Houses, Detached': 'ResidentialConstruction',
  'E-RESIDENTIAL DWELLING/GARAGE - ONE SFD': 'ResidentialConstruction',
  'BLD-DUPLEX': 'ResidentialConstruction',
  'BLD-MFR': 'ResidentialConstruction',
}
function details(a, date) {
  if (
    a.State !== 'WA' ||
    !Object.hasOwn(a, 'City') ||
    !Object.hasOwn(a, 'Zip') ||
    (a.Zip != null && !Number.isInteger(a.Zip)) ||
    (a.Census_Block && !/^53063\d{10}$/.test(a.Census_Block)) ||
    (a.Block_Group && !/^53063\d{7}$/.test(a.Block_Group)) ||
    (a.Census_Block &&
      a.Block_Group &&
      !a.Census_Block.startsWith(a.Block_Group)) ||
    !(
      Number.isFinite(a.X) &&
      Number.isFinite(a.Y) &&
      a.X > -118.1 &&
      a.X < -117 &&
      a.Y > 47 &&
      a.Y < 48.1
    )
  )
    throw Error('Invalid Spokane permit geography')
  const description = a.Permit_Description
  const action = /^NEW\b|^CONSTRUCT\b/i.test(description)
    ? 'New'
    : /\bREBUILD\b/i.test(description)
      ? 'Replacement'
      : null
  return {
    description,
    address: site(a.Address, a.City, a.Zip == null ? null : String(a.Zip)),
    kind: kinds[a.Permit_Type],
    action,
    issue: null,
    final: date,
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
    throw Error('Invalid permit date')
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
    throw Error('Expected the original permit list row')
  return day(row[dateField])
}
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit response')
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
    throw Error('Missing or conflicting permit')
  const parcel = validId(a.Parcel_Number)
  const result = details(a, date)
  for (const m of clean(result.description)
    .toUpperCase()
    .matchAll(
      /\b(?:UNIT|STE|SUITE|APT)\s*#?\s+([A-Z]?\d+[A-Z0-9-]*|[A-Z])\b/g,
    )) {
    if (m[1] !== result.address.unit_identifier) throw Error('Conflicting unit')
  }
  return { parcel, ...result }
}
const credit = 'Spokane Regional Transportation Council'

export async function handler({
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
    throw Error('Conflicting permit request')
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
