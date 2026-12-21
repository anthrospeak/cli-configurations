const layer =
  'https://publicmaps.franklintn.gov/arcgis/rest/services/Maps/BuildingPermits/MapServer/1/query'
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'ADDRKEY,Issue_Date,Permit_Num' ||
    typeof row.Permit_Num !== 'string' ||
    !/^\d{1,12}$/.test(row.Permit_Num) ||
    typeof row.ADDRKEY !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.ADDRKEY) ||
    typeof row.Issue_Date !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.Issue_Date) ||
    new Date(row.Issue_Date).toISOString() !== row.Issue_Date
  )
    throw invalidSourceRecord;
}
function identity(r) {
  if (!Number.isSafeInteger(r.ADDRKEY) || !Number.isSafeInteger(r.Issue_Date) || r.Issue_Date <= 0)
    throw Error('Missing permit address key or issue date')
  const row = {
    Permit_Num: r.Permit_Num,
    ADDRKEY: String(r.ADDRKEY),
    Issue_Date: new Date(r.Issue_Date).toISOString(),
  }
  check(row)
  return row
}
function where(row) {
  return (
    "Permit_Num='" +
    row.Permit_Num +
    "' AND ADDRKEY=" +
    row.ADDRKEY +
    " AND Issue_Date >= DATE '" +
    row.Issue_Date.slice(0, 10) +
    "' AND Issue_Date < DATE '" +
    new Date(Date.parse(row.Issue_Date) + 86400000).toISOString().slice(0, 10) +
    "'"
  )
}
function detail(data, row) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes,
    observed = identity(r)
  if (
    Object.keys(observed).some((k) => observed[k] !== row[k]) ||
    r.Permit_Type !== 'Building' ||
    r.Year !== Number(row.Issue_Date.slice(0, 4)) ||
    !r.Street_Num?.trim() ||
    !r.Street_Name?.trim()
  )
    throw invalidSourceRecord;
  return r
}

const suffix = {
  DRIVE: 'Dr',
  DR: 'Dr',
  ROAD: 'Rd',
  RD: 'Rd',
  WAY: 'Way',
  STREET: 'St',
  ST: 'St',
  LANE: 'Ln',
  LN: 'Ln',
  COURT: 'Ct',
  CT: 'Ct',
  AVENUE: 'Ave',
  AVE: 'Ave',
  AV: 'Ave',
  BOULEVARD: 'Blvd',
  BLVD: 'Blvd',
  CIRCLE: 'Cir',
  CIR: 'Cir',
  COVE: 'Cv',
  CV: 'Cv',
  HIGHWAY: 'Hwy',
  HWY: 'Hwy',
  PIKE: 'Pike',
  PARKWAY: 'Pkwy',
  PKWY: 'Pkwy',
  TRAIL: 'Trl',
  TRL: 'Trl',
  TERRACE: 'Ter',
  TER: 'Ter',
  PLACE: 'Pl',
  PL: 'Pl',
  PASS: 'Pass',
  LOOP: 'Loop',
  POINT: 'Pt',
  PT: 'Pt',
  TRACE: 'Trce',
  TRCE: 'Trce',
  RUN: 'Run',
  RIDGE: 'Rdg',
  RDG: 'Rdg',
  PATH: 'Path',
  BEND: 'Bnd',
  WALK: 'Walk',
  SQUARE: 'Sq',
  SQ: 'Sq',
  PLZ: 'Plz',
  ROW: 'Row',
  VW: 'Vw',
  BND: 'Bnd',
  GLN: 'Gln',
  FALLS: 'Fls',
  HILL: 'Hl',
  HL: 'Hl',
  GRN: 'Grn',
  CROSSING: 'Xing',
  XING: 'Xing',
}
const dirs = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  N: 'N',
  S: 'S',
  E: 'E',
  W: 'W',
  NE: 'NE',
  SE: 'SE',
  NW: 'NW',
  SW: 'SW',
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function site(r) {
  const number = clean(r.Street_Num),
    name = clean(r.Street_Name),
    type = suffix[clean(r.SUFFIX)]
  const pre = clean(r.Pre_Direction),
    post = clean(r.Post_Direction)
  const unit = clean(r.Unit_Num).replace(/^(?:(?:APT|STE|SUITE|UNIT) |# ?)/, '')
  const zip = clean(r.ZIP)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|NO ADDRESS|NOT ASSIGNED|NONE|NULL|NA|TBD|UNNAMED|PENDING|VACANT|TEST|UNAVAILABLE|WITHHELD|REDACTED|INVALID|LOT|BOX|BLDG|SUITE|UNIT|STE|APT)\b/.test(
      name,
    ) ||
    !type ||
    (pre && !dirs[pre]) ||
    (post && !dirs[post]) ||
    (zip && !/^37\d{3}$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit)) ||
    /^(?:0+|NA|TBD|UNKNOWN|NONE|NULL|UNIT|STE|SUITE|APT|UNK)$/.test(unit)
  )
    throw invalidSourceRecord;
  for (const note of [clean(r.Location), clean(r.Comments)]) {
    const start = /^(\d+[A-Z]?)\s+([A-Z][A-Z '-]*?)\s+([A-Z]+)\b/.exec(note)
    if (start && start[1] !== number && note.includes(' ' + name + ' '))
      throw Error('Permit number conflict')
    if (
      start &&
      suffix[start[3]] &&
      (start[1] !== number ||
        start[2] !== [pre, name].filter(Boolean).join(' ') ||
        suffix[start[3]] !== type)
    )
      throw Error('Permit street conflict')
    for (const m of note.matchAll(
      /\b(?:STE|SUITE|APT|UNIT)\.?\s+(?:#\s*)?([A-Z]?\d+[A-Z]?(?:-[A-Z0-9]+)?|[A-Z])\b/g,
    ))
      if (m[1] !== unit) throw invalidSourceRecord;
  }
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: dirs[pre] || null,
    street_post_directional_text: dirs[post] || null,
    unit_identifier: unit || null,
    city_name: null,
    state_code: 'TN',
    country_code: 'US',
    county_name: 'Williamson',
    postal_code: zip || null,
    plus_four_postal_code: null,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c] = input.captures.captures
  const q = c?.request.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    c.name !== 'permit' ||
    !input.capture_documents?.permit ||
    c.request.url !== layer ||
    c.request.method !== 'GET' ||
    q?.where?.length !== 1 ||
    q.outFields?.join() !== '*' ||
    q.f?.join() !== 'json' ||
    q.returnGeometry?.join() !== 'false' ||
    Object.keys(q).length !== 4
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('permit'))
  const row = identity(data.features[0].attributes)
  if (q.where[0] !== where(row)) throw invalidSourceRecord;
  const r = detail(data, row)
  const work = clean(r.Work_Type)
  const type =
    work === 'ADD'
      ? 'BuildingAddition'
      : clean(r.Facilities_Tax_Category) === 'RESIDENTIAL'
        ? 'ResidentialConstruction'
        : /^(?:RETAIL|OFFICE|BUSINESS|HOTEL|RESTAURANT)\b/.test(clean(r.DESCRIPT))
          ? 'CommercialConstruction'
          : 'GeneralBuilding'
  const permit = {
    permit_number: r.Permit_Num,
    permit_issue_date: row.Issue_Date.slice(0, 10),
    improvement_type: type,
    improvement_action:
      { NEW: 'New', ADD: 'Addition', REN: 'Alteration', 'B-OUT': 'Alteration' }[work] ?? null,
    // CODE denotes a process step. Neither inspection results nor completion are attested.
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', site(r))
  await emit('property_improvement', permit)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', {
    name: 'Franklin building permit ' + r.Permit_Num,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll("'", '%27'),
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
