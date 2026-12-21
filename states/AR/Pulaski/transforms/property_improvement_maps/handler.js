const root = 'https://maps.littlerock.gov/server/rest/services/Permits/MapServer/'
const url = (layer) => root + layer + '/query'
const day = (ms) => new Date(ms).toISOString().slice(0, 10)
const isDay = (x) =>
  typeof x === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(x) &&
  Number.isFinite(Date.parse(x)) &&
  day(Date.parse(x)) === x
const permit = (x) => typeof x === 'string' && /^\d{9}$/.test(x)
const query = (where) => ({
  where: [where],
  outFields: ['*'],
  orderByFields: ['PermitNumber,OBJECTID'],
  returnGeometry: ['false'],
  f: ['json'],
})
const byId = (id) => query("PermitNumber = '" + id + "'")
const tidy = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function local(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?)?$/.test(value) ||
    !isDay(value.slice(0, 10))
  )
    throw Error('Invalid city permit date')
  return value.slice(0, 10)
}
const types = { PLU: 'Plumbing', MEC: 'MechanicalHVAC', ELE: 'Electrical', BLD: 'GeneralBuilding' }
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  const rows = new Map(),
    ids = new Set()
  for (const { attributes: a } of data.features) {
    if (!permit(a.PermitNumber) || !Number.isSafeInteger(a.OBJECTID) || ids.has(a.OBJECTID))
      throw invalidSourceRecord;
    ids.add(a.OBJECTID)
    if (!rows.has(a.PermitNumber)) rows.set(a.PermitNumber, [])
    rows.get(a.PermitNumber).push(a)
  }
  return rows
}
function validate(rows, layer) {
  const a = rows[0]
  if (
    !a ||
    !Object.hasOwn(types, a.PermitType) ||
    a.Jurisdiction !== 'City of Little Rock' ||
    a.PropertyState !== 'AR' ||
    !(
      (layer === '0' && a.PermitStatus === 'Open') ||
      (layer === '1' && ['Closed', 'Voided'].includes(a.PermitStatus))
    )
  )
    throw Error('Wrong city, layer or permit type')
  const ignore = new Set(['Amount', 'FEEDESC', 'OBJECTID'])
  for (const r of rows) {
    if ([...Object.keys(a), ...Object.keys(r)].some((k) => !ignore.has(k) && a[k] !== r[k]))
      throw Error('Conflicting city permit rows')
  }
  const issued = local(a.PermitIssueDate)
  if (a.AppDate && local(a.AppDate) > issued) throw Error('Conflicting permit dates')
  return { request_identifier: a.PermitNumber, layer, issued }
}
function selected(data, layer) {
  const recordsById = records(data)
  if (recordsById.size !== 1) throw Error('Missing or conflicting permit')
  const rows = [...recordsById.values()][0]
  return { rows, row: validate(rows, layer) }
}
const suffixes =
  'Ave Blvd Cir Ct Cv Crk Dr Expy Grv Hts Hwy Ln Loop Pass Pkwy Pl Plz Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing Walk Aly Bnd Vw Hl Gln Mnr Mdw Vly Park Lndg Spgs Lk Pike Path Row Byp'.split(
    ' ',
  )
const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
function situs(line, city, zip, plus) {
  let raw = tidy(line).toUpperCase()
  if (
    /\b(?:NULL|NONE|UNKNOWN|TBD|VACANT|NO ADDRESS|UNASSIGNED|UNNAMED|UNAVAILABLE|MULTIPLE|NOT ASSIGNED|UNDETERMINED|P\.?O\.? BOX)\b/.test(
      raw,
    )
  )
    throw invalidSourceRecord;
  const unit = raw.match(/\s+(?:#\s*|(?:UNIT|APT|STE|SUITE)\s+#?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/)
  if (unit) raw = raw.slice(0, unit.index)
  if (/\b(?:UNIT|APT|STE|SUITE|BLDG|BUILDING)\b|[^A-Z0-9 '-]/.test(raw)) throw invalidSourceRecord;
  const tokens = raw.split(' ')
  const number = tokens.shift()
  const pre = direction.test(tokens[0]) ? tokens.shift() : null
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null
  const long = {
    PKY: 'PKWY',
    STREET: 'ST',
    ROAD: 'RD',
    DRIVE: 'DR',
    COURT: 'CT',
    AVENUE: 'AVE',
    CIRCLE: 'CIR',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
    TERRACE: 'TER',
    PLACE: 'PL',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
    HIGHWAY: 'HWY',
  }
  const last = tokens.at(-1)
  const suffix = suffixes.find((s) => s.toUpperCase() === (long[last] || last))
  if (suffix) tokens.pop()
  const town = tidy(city).toUpperCase()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !tokens.length ||
    tokens.some((t) => direction.test(t)) ||
    !/[A-Z]/.test(tokens.join(' ')) ||
    /^(?:UNKNOWN|NULL|TBD|NONE)$/.test(town) ||
    !/^[A-Z '-]*$/.test(town) ||
    (zip && (!/^\d{5}$/.test(zip) || zip === '00000')) ||
    (plus && !/^\d{4}$/.test(plus))
  )
    throw Error('Invalid site components')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: tokens.join(' '),
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: null,
    city_name: town || null,
    county_name: 'Pulaski',
    state_code: 'AR',
    country_code: 'US',
    postal_code: zip || null,
    plus_four_postal_code: plus || null,
  }
}
function writer({ input, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function evidence(key, request) {
    await writeJson('request_' + key, request)
    await link('source_http_request_has_source_document', 'request_' + key, input.capture_documents[key])
  }
  async function emit(type, name, data, ...keys) {
    await writeJson(name, data)
    for (const key of keys) await link(type + '_has_source_http_request', name, 'request_' + key)
  }
  return { link, evidence, emit }
}
function addressOf(a) {
  const street = tidy(a.PropertyAddress)
    .toUpperCase()
    .replace(/ U-([A-Z0-9-]+)$/, ' UNIT $1')
  if (tidy(a.PropertyCity).toUpperCase() !== 'LITTLE ROCK' || !/^\d{5}(?:-\d{4})?$/.test(a.PropertyZip))
    throw Error('Missing permit site')
  const [zip, plus] = a.PropertyZip.split('-')
  const address = situs(street, a.PropertyCity, zip, plus)
  if (
    /^(?:NONE|TBD|UNKNOWN|NULL|0+)$/.test(address.unit_identifier) ||
    !address.street_suffix_type ||
    /\bU-/.test(address.street_name)
  )
    throw invalidSourceRecord;
  // An unambiguous apartment or suite can be printed only in the project description.
  const units = [
    ...tidy(a.ProjectDesc)
      .toUpperCase()
      .matchAll(/\b(?:SUITE|APT|APARTMENT|STE)\s+#?([A-Z]?\d+[A-Z0-9-]*)\b/g),
  ].map((m) => m[1])
  if (new Set([address.unit_identifier, ...units].filter(Boolean)).size > 1)
    throw invalidSourceRecord;
  if (units.length) address.unit_identifier = units[0]
  return address
}
function fees(rows) {
  if (rows.some((r) => r.Amount == null)) return undefined
  let cents = 0
  for (const { Amount: v } of rows) {
    if (!Number.isFinite(v) || v < 0 || Math.abs(v * 100 - Math.round(v * 100)) > 1e-6)
      throw Error('Invalid permit fee')
    cents += Math.round(v * 100)
  }
  return cents / 100
}
async function mapPreparedRecord(ctx) {
  const { input, readCapture } = ctx
  const [cap] = input.captures.captures
  const req = cap?.request
  const layer = ['0', '1'].find((i) => url(i) === req?.url)
  if (!layer || input.captures.captures.length !== 1 || cap.name !== 'permit' || req.method !== 'GET')
    throw invalidSourceRecord;
  const { rows, row } = selected(JSON.parse(await readCapture('permit')), layer)
  if (input.captures.request_identifier !== row.request_identifier)
    throw invalidSourceRecord;
  const expected = byId(row.request_identifier),
    q = req.multiValueQueryString
  if (
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(q[k]))
  )
    throw Error('Wrong city permit query')
  const a = rows[0]
  const address = addressOf(a)
  const { emit, evidence, link } = writer(ctx)
  await evidence('permit', req)
  let type = types[a.PermitType]
  if (a.PermitType === 'BLD') {
    if (/\b(?:WINDOWS?|EXTERIOR DOORS?)\b/i.test(a.ProjectDesc)) type = 'ExteriorOpeningsAndFinishes'
    else if (a.WorkClassMapped === 'ADDITION') type = 'BuildingAddition'
    else if (a.WorkClassMapped === 'DEMOLITION') type = 'Demolition'
    else if (a.BldUseCode?.startsWith('RES')) type = 'ResidentialConstruction'
    else if (a.BldUseCode === 'COMM') type = 'CommercialConstruction'
  }
  const action =
    {
      NEW: 'New',
      REPAIR: 'Repair',
      ADDITION: 'Addition',
      ALTERATION: 'Alteration',
      REPLACEMENT: 'Replacement',
      DEMOLITION: 'Remove',
    }[a.WorkClassMapped] ?? null
  const status =
    a.PermitStatus === 'Voided'
      ? 'Cancelled'
      : a.PermitMileStone === 'COMPLETED'
        ? 'Completed'
        : a.PermitStatus === 'Open'
          ? 'Permitted'
          : null
  const contractor = tidy(a.Contractor).replace(/&amp;/g, '&')
  const specialist = /^(Plumbing|Electrical|Mechanical|Roofing)$/i.test(a.ContractorTrade)
  const fact = {
    permit_number: a.PermitNumber,
    permit_issue_date: row.issued,
    application_received_date: a.AppDate ? local(a.AppDate) : null,
    improvement_type: type,
    improvement_status: status,
    improvement_action: action,
    completion_date: null,
    contractor_type: specialist && contractor ? 'Specialist' : null,
    fee: fees(rows),
  }
  await emit('property_improvement', 'improvement', fact, 'permit')
  await emit('normalized_address', 'address', address, 'permit')
  await link('property_improvement_has_address', 'improvement', 'address')
  // Contractor contains a mix of account captions, people and firms.
  if (
    /\b(?:LLC|INC|CORP|LTD|COMPANY|SERVICES|SERVICE|PLUMBING|ELECTRIC|ELECTRICAL|WATER HEATERS|RESTORATION)\.?$/i.test(
      contractor,
    ) &&
    !/^(?:ESCROW|OWNER|RES ELEC ONLY|NONE)\b|\b(?:LLC|INC)\s+\S/i.test(contractor)
  ) {
    await emit('company', 'contractor', { name: contractor, sunbiz_document_number: null }, 'permit')
    await link('property_improvement_has_contractor', 'improvement', 'contractor')
  }
  await emit(
    'file',
    'file',
    {
      name: 'Little Rock permit ' + a.PermitNumber,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    'permit',
  )
  await link('property_improvement_has_file', 'improvement', 'file')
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
