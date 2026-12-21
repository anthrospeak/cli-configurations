const url = 'https://maps.fayetteville-ar.gov/server/rest/services/Permits/MapServer/0/query'
const day = (ms) => new Date(ms).toISOString().slice(0, 10)
const validDate = (d) =>
  typeof d === 'string' &&
  /^20\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  day(Date.parse(d)) === d
const permit = (v) => typeof v === 'string' && /^[A-Z]{2,10}-20\d{2}-\d{4,6}$/.test(v)
const query = (where) => ({
  where: [where],
  outFields: ['*'],
  returnGeometry: ['false'],
  orderByFields: ['OBJECTID'],
  f: ['json'],
})
const byId = (id) => query("PERMITNUMBER = '" + id + "'")
const types = {
  'Residential Building Permit': 'ResidentialConstruction',
  'Commercial Building Permit': 'CommercialConstruction',
  'Electrical Permit': 'Electrical',
  'Plumbing Permit': 'Plumbing',
  'Mechanical Permit': 'MechanicalHVAC',
  'Demolition Permit': 'Demolition',
  'ROW Construction Permit': 'RightOfWayPermit',
  Grading: 'SiteDevelopment',
  'Sign Permit': null,
}
function read(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  const ids = new Set()
  return data.features.map(({ attributes: a }) => {
    if (
      !permit(a?.PERMITNUMBER) ||
      ids.has(a.PERMITNUMBER) ||
      !Number.isSafeInteger(a.OBJECTID) ||
      a.OBJECTID <= 0 ||
      !Number.isSafeInteger(a.ISSUEDATE) ||
      !validDate(day(a.ISSUEDATE))
    )
      throw invalidSourceRecord;
    ids.add(a.PERMITNUMBER)
    return a
  })
}
const row = (a) => ({
  request_identifier: a.PERMITNUMBER,
  object_id: String(a.OBJECTID),
  issued: day(a.ISSUEDATE),
})
function single(data) {
  const records = read(data)
  if (records.length !== 1 || !Object.hasOwn(types, records[0].PM_TYPE))
    throw Error('Expected one supported city permit')
  const a = records[0]
  if (
    !/^[1-9]\d*[A-Z]?\s+[A-Z0-9]/i.test(a.FULLADD) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|NONE|NULL|VACANT|UNNAMED|NO ADDRESS|REDACTED|UNAVAILABLE|MULTIPLE|PENDING)\b/i.test(
      a.FULLADD,
    ) ||
    /address (?:change|request)|change (?:of )?address|new address|wrong address/i.test(a.DESCRIPTION) ||
    /[?&](?:token|key|access_token|sessionid|api_key)=/i.test(a.URL)
  )
    throw invalidSourceRecord;
  if (a.FINALIZEDATE != null && (!Number.isSafeInteger(a.FINALIZEDATE) || a.FINALIZEDATE < a.ISSUEDATE))
    throw Error('Conflicting city dates')
  return a
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|LN|LANE|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(m[3]) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], m[6]].join(' '),
    ) ||
    /^[-0]+$/.test(m[6])
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      LANE: 'Ln',
    }[m[4]] || (m[4] ? m[4][0] + m[4].slice(1).toLowerCase() : null)
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    city_name: null,
    state_code: 'AR',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}

function site(a) {
  // FULLADD prints trailing unit numbers without a marker. Leave city and ZIP
  // absent. Fayetteville also issues permits for nearby communities.
  const text = clean(a.FULLADD).replace(
    / (ST|DR|LN|RD|AVE|BLVD|CT|WAY|LOOP|PL|CIR|TRL) ([A-Z]?\d+[A-Z]?)$/,
    ' $1 UNIT $2',
  )
  const addr = address(text)
  const desc = clean(a.DESCRIPTION)
  const units = [...desc.matchAll(/\b(?:SUITE|APT|STE|UNIT)\s*#?\s*([A-Z]?\d+[A-Z]?)\b/g)]
  if (!addr.street_suffix_type || units.some((m) => m[1] !== addr.unit_identifier))
    throw Error('Ambiguous permit street or unit')
  return addr
}
async function mapPreparedRecord(ctx) {
  const { input, readCapture, writeJson, writeRelationship } = ctx
  const [c, ...more] = input.captures.captures
  const req = c?.request
  const a = single(JSON.parse(await readCapture('permit')))
  const r = row(a)
  const q = req?.multiValueQueryString
  const expected = byId(a.PERMITNUMBER)
  if (
    more.length ||
    c?.name !== 'permit' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    req.body != null ||
    input.captures.request_identifier !== a.PERMITNUMBER ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await writeJson('request', req)
  await link('source_http_request_has_source_document', 'request', input.capture_documents.permit)
  async function emit(type, name, data) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'request')
  }
  const work = clean(a.PM_WCLASS)
  const desc = clean(a.DESCRIPTION)
  const status =
    {
      Complete: 'Completed',
      Issued: 'Permitted',
      Cancelled: 'Cancelled',
      Voided: 'Cancelled',
      'On Hold': 'OnHold',
    }[a.PM_STATUS] ?? null
  const type = work === 'ADDITION' ? 'BuildingAddition' : types[a.PM_TYPE]
  let action = null
  if (work === 'ADDITION') action = 'Addition'
  else if (type === 'Demolition') action = 'Remove'
  else if (
    /CHANGE ?OUT|REPLACEMENT/.test(work) ||
    /\b(REPLACE|REPLACING|CHANGE OUT|PANEL SWAP)\b/.test(desc)
  )
    action = 'Replacement'
  else if (/^NEW\b/.test(work) || /^(NEW |INSTALL NEW )/.test(desc)) action = 'New'
  else if (/^(REMODEL|ALTERATION)$/.test(work)) action = 'Alteration'
  else if (work === 'REPAIR') action = 'Repair'
  const record = {
    permit_number: a.PERMITNUMBER,
    permit_issue_date: r.issued,
    improvement_type: type,
    improvement_status: status,
    improvement_action: action,
    completion_date: null,
    contractor_type: null,
  }
  // Finalized is a permit lifecycle date. VALUE is a valuation, not a fee.
  if (a.PM_STATUS === 'Complete' && a.FINALIZEDATE != null)
    record.permit_close_date = day(a.FINALIZEDATE)
  await emit('property_improvement', 'improvement', record)
  await emit('normalized_address', 'address', site(a))
  await link('property_improvement_has_address', 'improvement', 'address')
  if (
    a.URL &&
    !/^https:\/\/egov\.fayetteville-ar\.gov\/energov_prod\/selfservice#\/permit\/[0-9a-f-]{36}$/i.test(
      a.URL,
    )
  )
    throw invalidSourceRecord;
  await emit('file', 'file', {
    name: 'Fayetteville permit ' + a.PERMITNUMBER,
    original_url: a.URL || input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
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
