const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNKNOWN|UNK|NO SITUS|UNAVAILABLE|WITHHELD|REDACTED|PENDING|PLACEHOLDER|MISSING|CONFIDENTIAL|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IL (60\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (!place || bad.test(place[1]) || typeof unit !== 'string' || !line)
    throw Error('Missing Will property address')
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw Error('Conflicting unit')
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw Error('Invalid unit')
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^(?:[1-9]\d*[A-Z]?|\d{1,2}[NSEW]\d{3})$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNKNOWN|VACANT|PO BOX)\b/.test(name)
  )
    throw Error('Ambiguous or placeholder situs')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IL',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Will',
    country_code: 'US',
    route_number: null,
  }
}
// City of Naperville Building Permits, CC0, item d13ad71731234cfa8793b75705c3dbe2.
// This city spans DuPage and Will. DuPage Township is in Will County.
const url =
  'https://services1.arcgis.com/rXJ6QApc2sOtl1Pd/arcgis/rest/services/Building_Permits_View/FeatureServer/0/query'
const classes = {
  'RESD BUILDING ADDITION': 'BuildingAddition',
  'RESD BUILDING ALTERATION': 'ResidentialConstruction',
  'SINGLE FAMILY HOME': 'ResidentialConstruction',
  'RESD ENCLOSED ACCESSORY STRUCTURE': 'ResidentialConstruction',
  TOWNHOUSE: 'ResidentialConstruction',
  'TOWNHOUSE UNITS': 'ResidentialConstruction',
  DUPLEX: 'ResidentialConstruction',
  'COMMERCIAL BUILDING ALTERATION': 'CommercialConstruction',
  'COMMERCIAL BUILDING - NEW OR ADDITION': 'CommercialConstruction',
  'COMMERCIAL ROOFING/RTU/EXTERIOR REPAIR': 'CommercialConstruction',
  'RESD DEMOLITION': 'Demolition',
  'COMMERCIAL BUILDING DEMOLITION': 'Demolition',
  'FIRE SUPPRESSION SYSTEM': 'FireProtectionSystem',
  'FIRE ALARM': 'FireProtectionSystem',
  'ABOVE-GROUND POOL/SPA/HOT TUB': 'PoolSpaInstallation',
  'IN-GROUND POOL/SPA/HOT TUB': 'PoolSpaInstallation',
  'DRIVEWAY/SIDEWALK/STOOP': 'DrivewayPermit',
  'PARKING LOT/DRIVEWAY/SIDEWALKS': 'SiteDevelopment',
  'DEVELOPMENT/SITE IMPROVEMENTS': 'SiteDevelopment',
  'PATIO/ATHLETIC COURT': 'SiteDevelopment',
  'RESD ELECTRIC VEHICLE CHARGING STATION': 'Electrical',
  'COMM ELECTRIC VEHICLE CHARGING STATION': 'Electrical',
  GENERATOR: 'Electrical',
  ELECTRICAL: 'Electrical',
  PLUMBING: 'Plumbing',
  'LAWN IRRIGATION SYSTEM': 'LandscapeIrrigation',
  'SOLAR/PHOTOVOLTAIC': 'Solar',
  FENCE: 'Fencing',
  DECK: 'GeneralBuilding',
  'NEW ELEVATOR': 'GeneralBuilding',
  'FOUNDATION ONLY': 'GeneralBuilding',
  'GAZEBO/PERGOLA/PAVILION': 'GeneralBuilding',
  'TREE REMOVAL': 'VegetationRemoval',
}
function day(v) {
  if (!Number.isSafeInteger(v) || v < Date.UTC(2020, 0, 1)) throw Error('Invalid ArcGIS date')
  return new Date(v).toISOString().slice(0, 10)
}
function parse(a) {
  const prefixes = { Wheatland: '01', DuPage: '02' }
  if (
    !Object.hasOwn(prefixes, a.TOWNSHIP) ||
    typeof a.PARCELNUMBER !== 'string' ||
    !/^0[12]\d{8}0000$/.test(a.PARCELNUMBER) ||
    !a.PARCELNUMBER.startsWith(prefixes[a.TOWNSHIP]) ||
    a.STATE !== 'IL' ||
    a.CITY !== 'NAPERVILLE' ||
    !/^605(?:40|63|65|64)$/.test(a.POSTALCODE)
  )
    throw Error('Outside supported Will permit area')
  if (
    !Object.hasOwn(classes, a.PERMITWORKCLASS) ||
    !['ISSUED', 'COMPLETE', 'EXPIRED', 'CANCELLED'].includes(a.PERMITSTATUS) ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID < 1 ||
    typeof a.PERMITNUMBER !== 'string' ||
    !/^[-A-Z0-9]{3,50}$/.test(a.PERMITNUMBER) ||
    !Object.hasOwn(a, 'UNITORSUITE') ||
    !Object.hasOwn(a, 'PREDIRECTION') ||
    typeof a.STREETNUMBER !== 'string' ||
    !/^[1-9]\d*[A-Z]?$/.test(a.STREETNUMBER) ||
    (a.PREDIRECTION != null && !/^(N|S|E|W|NW|NE|SE|SW)$/.test(a.PREDIRECTION)) ||
    !clean(a.STREETNAME) ||
    !clean(a.STREETTYPE)
  )
    throw Error('Unverified permit')
  const site = address(
    [a.STREETNUMBER, a.PREDIRECTION, a.STREETNAME, a.STREETTYPE]
      .map(clean)
      .filter(Boolean)
      .join(' '),
    clean(a.UNITORSUITE),
    a.CITY + ' ' + a.STATE + ' ' + a.POSTALCODE,
  )
  if (
    site.street_name !== clean(a.STREETNAME) ||
    site.street_pre_directional_text !== (a.PREDIRECTION || null)
  )
    throw Error('Conflicting permit address components')
  const permit = {
    permit_number: a.PERMITNUMBER,
    permit_issue_date: day(a.ISSUEDATE),
    application_received_date: a.APPLYDATE === null ? null : day(a.APPLYDATE),
    permit_close_date: a.FINALIZEDATE === null ? null : day(a.FINALIZEDATE),
    improvement_type: classes[a.PERMITWORKCLASS],
    improvement_status:
      { ISSUED: 'Permitted', COMPLETE: 'Completed', CANCELLED: 'Cancelled' }[a.PERMITSTATUS] ||
      null,
    completion_date: null,
    contractor_type: null,
  }
  if (
    permit.application_received_date > permit.permit_issue_date ||
    (permit.permit_close_date && permit.permit_close_date < permit.permit_issue_date)
  )
    throw Error('Conflicting permit dates')
  const work = a.PERMITWORKCLASS,
    desc = clean(a.DESCRIPTION)
  if (work === 'RESD BUILDING ADDITION') permit.improvement_action = 'Addition'
  else if (work.endsWith('BUILDING ALTERATION')) permit.improvement_action = 'Alteration'
  else if (work.endsWith('DEMOLITION') || work === 'TREE REMOVAL')
    permit.improvement_action = 'Remove'
  else if (/\breplac(?:e|ing|ement)\b/i.test(desc)) permit.improvement_action = 'Replacement'
  else if (
    work === 'NEW ELEVATOR' ||
    /\b(?:new installation|new home construction|new patio|unfenced area)\b/i.test(desc)
  )
    permit.improvement_action = 'New'
  return { site, permit }
}
function where(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'ISSUEDATE,OBJECTID,PERMITNUMBER' ||
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID <= 0 ||
    !Number.isSafeInteger(row.ISSUEDATE) ||
    typeof row.PERMITNUMBER !== 'string' ||
    !/^[A-Z0-9-]{3,50}$/.test(row.PERMITNUMBER)
  )
    throw Error('Use the original permit list row')
  return 'OBJECTID=' + row.OBJECTID + " AND PERMITNUMBER='" + row.PERMITNUMBER + "'"
}
const selection = ({ OBJECTID, PERMITNUMBER, ISSUEDATE }) => ({ OBJECTID, PERMITNUMBER, ISSUEDATE })
async function get(tools, filter) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [filter],
      outFields: ['*'],
      orderByFields: ['OBJECTID ASC'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Naperville HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit response')
  return { response, records: data.features.map((f) => f.attributes) }
}
export async function list({ from, to, params, tools, ...extra }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(extra).length ||
    from > to ||
    [from, to].some(
      (d) =>
        typeof d !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
        new Date(d).toISOString().slice(0, 10) !== d,
    )
  )
    throw Error('Expected only inclusive calendar dates')
  const rows = []
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const start = new Date(t).toISOString().slice(0, 10),
      end = new Date(t + 86400000).toISOString().slice(0, 10)
    const filter =
      "ISSUEDATE >= DATE '" +
      start +
      "' AND ISSUEDATE < DATE '" +
      end +
      "' AND TOWNSHIP IN ('Wheatland','DuPage')"
    const { records } = await get(tools, filter)
    let previous = 0
    for (const a of records) {
      if (day(a.ISSUEDATE) !== start || a.OBJECTID <= previous)
        throw Error('Conflicting permit list')
      previous = a.OBJECTID
      // The table also includes waste carts, tax stamps and event registrations.
      if (!Object.hasOwn(classes, a.PERMITWORKCLASS)) continue
      try {
        parse(a)
      } catch {
        continue
      }
      rows.push(selection(a))
    }
  }
  return { rows, portalTotal: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('No additional selectors')
  const { response, records } = await get(tools, where(input))
  if (records.length !== 1 || Object.entries(input).some(([k, v]) => records[0][k] !== v))
    throw Error('Permit changed or missing')
  parse(records[0])
  await tools.capture.save('permit', response)
}
