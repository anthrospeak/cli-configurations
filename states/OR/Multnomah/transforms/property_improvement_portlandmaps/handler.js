const url =
  'https://www.portlandmaps.com/arcgis/rest/services/Public/BDS_Permit/MapServer/22/query'
const kinds = {
  ET: 'Electrical',
  PT: 'Plumbing',
  MT: 'MechanicalHVAC',
  RS: 'ResidentialConstruction',
  CO: 'CommercialConstruction',
  SD: 'SiteDevelopment',
  FS: 'FireProtectionSystem',
}
const application = /^\d{4}-\d{6}-[A-Z0-9]{3}-\d{2}-(ET|PT|MT|RS|CO|SD|FS)$/
// ArcGIS stores Pacific local timestamps and returns epoch milliseconds. US Pacific rules since 1987.
function day(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ms < Date.UTC(1987, 0, 1, 8) ||
    ms >= Date.UTC(2100, 0, 1)
  )
    throw invalidSourceRecord;
  const year = new Date(ms).getUTCFullYear()
  function sunday(month, date, hour) {
    const start = Date.UTC(year, month, date, hour)
    return start + ((7 - new Date(start).getUTCDay()) % 7) * 86400000
  }
  const start = year >= 2007 ? sunday(2, 8, 10) : sunday(3, 1, 10)
  const end = year >= 2007 ? sunday(10, 1, 9) : sunday(9, 25, 9)
  return new Date(ms - (ms >= start && ms < end ? 7 : 8) * 3600000)
    .toISOString()
    .slice(0, 10)
}
function key(a) {
  if (
    a.COUNTY !== 'Multnomah' ||
    !Number.isSafeInteger(a.FOLDERKEY) ||
    a.FOLDERKEY <= 0 ||
    typeof a.APPLICATION !== 'string' ||
    !application.test(a.APPLICATION) ||
    a.APPLICATION.slice(-2) !== a.FOLDERTYPE ||
    !Object.hasOwn(kinds, a.FOLDERTYPE)
  )
    throw invalidSourceRecord;
  return {
    folder: String(a.FOLDERKEY),
    permit: a.APPLICATION,
    issued: day(a.ISSUED),
  }
}
function where(row) {
  return (
    "COUNTY='Multnomah' AND FOLDERKEY=" +
    row.folder +
    " AND APPLICATION='" +
    row.permit +
    "' AND " +
    range(row.issued, row.issued)
  )
}
function range(from, to) {
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  return "ISSUED >= DATE '" + from + "' AND ISSUED < DATE '" + next + "'"
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const suffixes = {
  ST: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  DR: 'Dr',
  LN: 'Ln',
  RD: 'Rd',
  CT: 'Ct',
  TER: 'Ter',
  PL: 'Pl',
  WAY: 'Way',
  BLVD: 'Blvd',
  CIR: 'Cir',
  HWY: 'Hwy',
  PKWY: 'Pkwy',
  LOOP: 'Loop',
  PLZ: 'Plz',
  SQ: 'Sq',
  TRL: 'Trl',
  ALY: 'Aly',
  PATH: 'Path',
  ROW: 'Row',
  WALK: 'Walk',
  VW: 'Vw',
  PT: 'Pt',
  HTS: 'Hts',
  RTE: 'Rte',
  XING: 'Xing',
}
const placeholder =
  /\b(?:NONE|NULL|NA|N A|TO BE DETERMINED|UNLOCATED|NOT PROVIDED|NO STREET|PENDING|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|TBA|VACANT|VARIOUS|MULTIPLE|NOT AVAILABLE|NOT ASSIGNED|NO ADDRESS|UNDETERMINED|UNAVAILABLE|UNDEVELOPED|ADDRESS PENDING|NO NAME|UNDEFINED|UNSPECIFIED|UNADDRESSED|NOT APPLICABLE|LOT|TRACT|BOX|UNIT|APT|SUITE|STE|APARTMENT|LEVY CODE)\b/
function address(
  number,
  dir,
  name,
  suffix,
  unit,
  city,
  state,
  postal,
  site = true,
) {
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(postal)
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(number) ||
    !/^(?:[NS][EW]?|[EW])?$/.test(dir) ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    placeholder.test(name) ||
    (suffix && !Object.hasOwn(suffixes, suffix)) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        placeholder.test(unit) ||
        /^0+$/.test(unit))) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    placeholder.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    (site && state !== 'OR') ||
    (postal &&
      (!zip ||
        /^(?:00000|99999)$/.test(zip[1]) ||
        (site && !/^97/.test(postal))))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    ...(site ? { county_name: 'Multnomah' } : {}),
    city_name: city,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    street_suffix_type: suffixes[suffix] || null,
    unit_identifier: unit || null,
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const data = JSON.parse(await readCapture('permit'))
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const row = key(a)
  if (a.PUBLISH_STATUS !== 1) throw Error('Unpublished permit')
  if (
    input.captures.request_identifier != null &&
    input.captures.request_identifier !== row.folder
  )
    throw invalidSourceRecord;
  const clause = req.multiValueQueryString?.where
  if (
    clause?.length !== 1 ||
    clause[0] !== where(row) ||
    a.SEQUENCE !== row.permit.split('-')[1] ||
    a.YEAR !== row.permit.slice(2, 4) ||
    a.PORTLAND_MAPS_URL !==
      'https://www.portlandmaps.com/detail/permit/' + row.folder + '_did/'
  )
    throw invalidSourceRecord;
  const types = {
    ET: 'Electrical Permit',
    PT: 'Plumbing Permit',
    MT: 'Mechanical Permit',
    RS: 'Residential 1 & 2 Family Permit',
    CO: 'Commercial Building Permit',
    SD: 'Site Development Permit',
    FS: 'Fire Systems Permit',
  }
  if (clean(a.PERMIT) !== clean(types[a.FOLDERTYPE]))
    throw invalidSourceRecord;
  const site = address(
    clean(a.HOUSE),
    clean(a.DIRECTION),
    clean(a.PROPSTREET),
    clean(a.STREETTYPE),
    '',
    clean(a.CITY),
    'OR',
    '',
  )
  const description = clean(a.DESCRIPTION)
  // There is no dedicated unit or ZIP field. Do not collapse work at another street or a particular unit onto the parent site.
  for (const m of description.matchAll(
    /\b(?:WORK AT|WORK FOR|ADDRESS|LOCATED AT)\s*[:#]?\s*(\d+[A-Z]?)\s+/g,
  ))
    if (m[1] !== site.street_number)
      throw invalidSourceRecord;
  if (
    /\b(?:APTS?|APARTMENTS?|SUITES?|STE|UNITS?)\b\.?\s*#?\s*(?:[A-Z]*\d+[A-Z0-9-]*|[A-Z])\b|\b(?:ST|AVE|RD|DR|PL|BLVD|WAY|LN|CT|TER|CIR|HWY|PKWY)\.?\s*#\s*[A-Z0-9-]+\b/.test(
      description,
    )
  )
    throw Error('Unit-specific work without structured unit')
  for (const m of description.matchAll(
    /\b(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9'-]+(?: [A-Z0-9'-]+){0,4}?) (ST|AVE|RD|DR|PL|BLVD|WAY|LN|CT|TER|CIR|HWY|PKWY)\b/g,
  )) {
    if (
      m[1] !== site.street_number ||
      (m[2] && m[2] !== site.street_pre_directional_text) ||
      m[3] !== site.street_name ||
      m[4] !== clean(a.STREETTYPE)
    )
      throw invalidSourceRecord;
  }
  const status =
    {
      FINAL: 'Completed',
      ISSUED: 'Permitted',
      'UNDER INSPECTION': 'InProgress',
      'UNDER CONSTRUCTION': 'InProgress',
      'ON HOLD': 'OnHold',
      CANCELLED: 'Cancelled',
      CANCELED: 'Cancelled',
      VOID: 'Cancelled',
    }[clean(a.STATUS)] || null
  const final = a.FINALED == null ? null : day(a.FINALED)
  if (final && (status !== 'Completed' || final < row.issued))
    throw invalidSourceRecord;
  const work = clean(a.WORK_DESCRIPTION)
  const improvement = {
    permit_number: row.permit,
    permit_issue_date: row.issued,
    improvement_type: kinds[a.FOLDERTYPE],
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
  }
  if (final) improvement.permit_close_date = final
  const action = {
    'NEW CONSTRUCTION': 'New',
    NEW: 'New',
    ADDITION: 'Addition',
    ALTERATION: 'Alteration',
    REPAIR: 'Repair',
    REPLACEMENT: 'Replacement',
    DEMOLITION: 'Remove',
    REMOVAL: 'Remove',
    GRADING: 'Other',
  }[work]
  if (action) improvement.improvement_action = action
  else if (/^REPLACE(MENT OF)?\b/.test(description))
    improvement.improvement_action = 'Replacement'
  if (work === 'DEMOLITION') improvement.improvement_type = 'Demolition'
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', site)
  await emit('property_improvement', improvement)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await emit('file', {
    name: 'Portland ' + a.PERMIT.trim() + ' ' + row.permit,
    original_url: a.PORTLAND_MAPS_URL,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // This is the published state tax-lot identifier, not the county property account.
  if (
    (a.GIS_LOCATION_TYPE === 'TAX LOT MATCH' ||
      (a.GIS_LOCATION_TYPE === 'Building Footprint' &&
        Number.isSafeInteger(a.PROPKEY) &&
        a.PROPKEY > 0)) &&
    typeof a.STATEIDKEY === 'string' &&
    /^\d+[NS]\d+[EW]\d{2}[A-Z]{0,2} +\d+$/.test(a.STATEIDKEY)
  ) {
    await emit('parcel', { parcel_identifier: a.STATEIDKEY })
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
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
