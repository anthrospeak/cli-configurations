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
    throw Error('Missing, conflicting or unsupported Pierce situs')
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
    throw Error('Invalid Pierce date')
  return new Date(ms).toISOString().slice(0, 10)
}
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'applicationNumber,issuedDate' ||
    !Number.isSafeInteger(row.applicationNumber) ||
    row.applicationNumber <= 0
  )
    throw Error('Expected original Pierce permit row')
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
    throw Error('Missing or truncated permits')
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
    throw Error('Missing, ambiguous or conflicting issued permit')
  const site = address(a.siteAddress)
  for (const match of (a.workDescription || '')
    .toUpperCase()
    .matchAll(
      /\b(?:UNIT|APT|STE|SUITE)\s*#?\s+([A-Z]?\d+[A-Z0-9-]*|[A-Z])\b/g,
    )) {
    if (match[1] !== site.unit_identifier)
      throw Error('Conflicting unit in description')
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
async function request(tools, q) {
  const r = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: q,
  })
  if (r.status !== 200) throw Error('Pierce permit HTTP ' + r.status)
  return r
}
function midnight(day) {
  const ms = Date.parse(day + 'T00:00:00Z')
  if (
    typeof day !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(day) ||
    !Number.isFinite(ms) ||
    new Date(ms).toISOString().slice(0, 10) !== day
  )
    throw Error('Invalid date')
  return ms
}
export async function list({ from, to, params, tools }) {
  const start = midnight(from),
    end = midnight(to) + 86400000
  if (Object.keys(params || {}).length || start >= end)
    throw Error('Expected issue dates only')
  const next = new Date(end).toISOString().slice(0, 10)
  const types = Object.keys(kinds)
    .map((t) => "'" + t + "'")
    .join(',')
  const r = await request(tools, {
    where: [
      "issuedDate >= DATE '" +
        from +
        "' AND issuedDate < DATE '" +
        next +
        "' AND applicationType IN (" +
        types +
        ')',
    ],
    outFields: ['applicationNumber,issuedDate'],
    orderByFields: ['applicationNumber ASC'],
    returnGeometry: ['false'],
    f: ['json'],
  })
  const rows = records(r.json()),
    seen = new Set()
  for (const row of rows) {
    const day = selector(row)
    if (day < from || day > to || seen.has(row.applicationNumber))
      throw Error('Unexpected or duplicate permit row')
    seen.add(row.applicationNumber)
  }
  return rows
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('No permit overrides')
  selector(input)
  const r = await request(tools, query(input.applicationNumber))
  check(r.json(), input)
  await tools.capture.save(
    'permit-' + input.applicationNumber + '-' + input.issuedDate,
    r,
  )
}
