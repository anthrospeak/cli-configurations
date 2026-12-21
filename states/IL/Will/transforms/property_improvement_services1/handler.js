const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNKNOWN|UNK|NO SITUS|UNAVAILABLE|WITHHELD|REDACTED|PENDING|PLACEHOLDER|MISSING|CONFIDENTIAL|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IL (60\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (!place || bad.test(place[1]) || typeof unit !== 'string' || !line)
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
  if (!Number.isSafeInteger(v) || v < Date.UTC(2020, 0, 1)) throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return 'OBJECTID=' + row.OBJECTID + " AND PERMITNUMBER='" + row.PERMITNUMBER + "'"
}
const selection = ({ OBJECTID, PERMITNUMBER, ISSUEDATE }) => ({ OBJECTID, PERMITNUMBER, ISSUEDATE })
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [cap, ...rest] = input.captures.captures
  const req = cap?.request,
    q = req?.multiValueQueryString
  const data = JSON.parse(readCaptureBytes('permit').toString()),
    a = data.features?.[0]?.attributes
  if (
    rest.length ||
    cap.name !== 'permit' ||
    req.method !== 'GET' ||
    req.url !== url ||
    req.body != null ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !a ||
    !q ||
    Object.keys(q).length !== 5 ||
    Object.entries({
      where: where(selection(a)),
      outFields: '*',
      orderByFields: 'OBJECTID ASC',
      returnGeometry: 'false',
      f: 'json',
    }).some(([k, v]) => q[k]?.length !== 1 || q[k][0] !== v)
  )
    throw invalidSourceRecord;
  const { site, permit } = parse(a)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  for (const [type, obj] of Object.entries({
    normalized_address: site,
    property_improvement: permit,
    parcel: { parcel_identifier: a.PARCELNUMBER },
    file: { original_url, name: 'City of Naperville building permit ' + permit.permit_number },
  })) {
    await writeJson(type, obj)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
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
