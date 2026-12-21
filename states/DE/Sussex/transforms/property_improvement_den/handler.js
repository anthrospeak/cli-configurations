// Delaware Environmental Navigator. Only Sussex's digit–district–map–parcel
// facility keys, with one parcel and a printed street, are in scope.
const detailUrl = 'https://den.dnrec.delaware.gov/Detail/PermitDetail.aspx'
const pin = /^[1-5]-[1-5]\d-\d{2}\.\d{2}-\d{4,5}\.\d{2}$/
function validDate(d) {
  return (
    typeof d === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    d >= '1901-01-01' &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d
  )
}
function day(text) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text)
  if (!m) throw Error('Missing DNREC date')
  const d = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (!validDate(d)) throw Error('Invalid DNREC date')
  return d
}
function row(id, number, facility, type, issued) {
  if (
    !/^[1-9]\d{5,9}$/.test(id) ||
    !/^\d{4,10}$/.test(number) ||
    !/[1-9]/.test(number) ||
    !pin.test(facility) ||
    !/[1-9]/.test(facility.split('-').at(-1)) ||
    !['Well Permit', 'Septic Permit'].includes(type) ||
    !validDate(issued)
  )
    throw invalidSourceRecord;
  return { request_identifier: id, permit_number: number, facility, type, issued }
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:UNK|UNKNOWN|INVALID|UNSPECIFIED|UNLISTED|NOT PROVIDED|TO BE DETERMINED|NOT KNOWN|UNAVAILABLE|UNASSIGNED|UNNAMED|UNDETERMINED|UNADDRESSED|UNDEFINED|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:STREET|ADDRESS|NAME)|WITHHELD|REDACTED|VARIOUS|MULTIPLE|PENDING|TBD|TBA|NOT FOUND|MISSING|RESTRICTED|ADDRESS UNKNOWN|NONE|NULL|VACANT|TEST|N\/?A|P\.?\s*O\.? BOX)\b/
const suffixes =
  'Rd St Cir Dr Ln Ct Ave Pike Way Blvd Pl Pkwy Ter Sq Aly Hwy Trl Path Run Xing Walk Loop Mews Rdg Bnd Plz Pt Row Grn Vw Cv Ctr Gln Park Ext Tpke Hts Lndg'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function address(line, city = null, postal = null, state = 'DE') {
  // Some records print the unit between house number and street.
  const text = clean(line).replace(
    /^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/,
    '$1 $4 $2 $3',
  )
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2]))
    throw Error('Missing or placeholder street or unit')
  const words = m[1].split(' '),
    number = words.shift()
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const raw = words.pop()
  const suffix =
    suffixes.find((s) => s.toUpperCase() === raw) ??
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      AVENUE: 'Ave',
      CIRCLE: 'Cir',
      PLACE: 'Pl',
      TRAIL: 'Trl',
      PARKWAY: 'Pkwy',
      TERRACE: 'Ter',
      COURT: 'Ct',
      LANE: 'Ln',
      HIGHWAY: 'Hwy',
      BOULEVARD: 'Blvd',
    }[raw]
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const zip = /^([0-9][0-9][0-9]\d\d)(?:-(\d{4})?)?$/.exec(postal)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !words.length ||
    words.some(
      (w) =>
        /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(w) ||
        !/^[-A-Z0-9']+$/.test(w) ||
        /^(?:APT|STE|SUITE|BLDG|UNIT|LOT)$/.test(w),
    ) ||
    !/[A-Z]/.test(words.join('')) ||
    words.some((w) => /^0+$/.test(w)) ||
    (city !== null && (!/^[A-Z][A-Z '-]+$/.test(city) || unknown.test(city))) ||
    (postal !== null && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    county_name: 'Sussex',
    city_name: city,
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: m[2] ?? null,
    route_number: null,
  }
}

function parse(html) {
  const single = (re) => {
    const found = [...html.matchAll(re)]
    if (found.length !== 1) throw Error('Missing or conflicting permit field')
    return found[0][1].trim()
  }
  const id = single(/<form [^>]*action="\.\/PermitDetail\.aspx\?id=(\d+)&amp;Panel=ViewAll"/g)
  const facility = single(/<span id="FacilityNameLabel"[^>]*>Facility on ([0-9.-]+)<\/span>/g)
  const raw = clean(single(/<span id="FacilityAddressLabel"[^>]*>([^<]+)<\/span>/g))
  const m = /^([^,]+), ([A-Z '-]+), DE (199\d\d(?:-\d{4})?)(?: US)?$/.exec(raw)
  if (!m) throw Error('Missing Delaware permit street, city or ZIP')
  const site = address(m[1], m[2], m[3])
  const fields = new Map()
  for (const [, label, value] of html.matchAll(
    /<span class="dataLabel">([^<]+):<\/span>\s*<span class="dataValue"[^>]*>([^<]*)<\/span>/g,
  )) {
    if (fields.has(label)) throw Error('Duplicate permit field')
    fields.set(label, value.trim())
  }
  const type = fields.get('Permit type'),
    well = type === 'Well Permit'
  if (fields.get('Program') !== (well ? 'Well' : 'Septic System')) throw Error('Wrong permit program')
  const events = single(/<table [^>]*id="EventsGridView">([\s\S]*?)<\/table>/g)
  if (/Page\$/.test(events)) throw Error('Incomplete permit events')
  const rows = [...events.matchAll(/<td>(\d+\/\d+\/\d+)<\/td><td>([^<]+)<\/td><td>([\s\S]*?)<\/td>/g)]
  if (!rows.length || rows.length * 3 !== (events.match(/<td>/g) || []).length)
    throw invalidSourceRecord;
  function event(name) {
    const dates = rows.filter((r) => r[2] === name).map((r) => day(r[1]))
    if (new Set(dates).size > 1) throw Error('Conflicting permit event dates')
    return dates[0] ?? null
  }
  const issued = event(well ? 'Permit Approval' : 'Approved'),
    start = fields.get('Permit start date')
  if (!issued || !start || (start !== 'N/A' && day(start) !== issued))
    throw Error('Approval missing or conflicts with permit start')
  const key = row(id, fields.get('Permit number'), facility, type, issued)
  for (const [, date, label, comment] of rows) {
    day(date)
    if (label === 'Permit Approval' || label === 'Approved') {
      const note = clean(comment.split(/<br\s*\/?\s*>/i)[0])
      if (
        /^\d+ .+, .+, [A-Z]{2} \d{5}/.test(note) &&
        note.replace(/ US$/, '') !== raw.replace(/ US$/, '')
      )
        throw Error('Conflicting approval address')
    }
  }
  const received = event('Application Received')
  const completed = well ? event('Well Construction Completed') : null
  if ((received && received > issued) || (completed && completed < issued))
    throw Error('Inconsistent event chronology')
  const status = fields.get('Permit status')
  if (!status || /denied|withdraw|void|revok|cancel/i.test(status)) throw Error('Invalid permit status')
  const permit = {
    permit_number: key.permit_number,
    permit_issue_date: issued,
    application_received_date: received,
    completion_date: completed,
    contractor_type: null,
    improvement_type: well ? 'WellPermit' : null,
    improvement_status: completed
      ? 'Completed'
      : /^(?:Active|Approved|Call Notification Received)$/.test(status)
        ? 'Permitted'
        : null,
  }
  const note = clean(rows.find((r) => r[2] === 'Application Received')?.[3])
  if (['NEW', 'NEW CONSTRUCTION'].includes(note)) permit.improvement_action = 'New'
  if (['REPLACEMENT', 'COMPONENT REPLACEMENT'].includes(note)) permit.improvement_action = 'Replacement'
  if (note === 'REPAIR') permit.improvement_action = 'Repair'
  return { key, permit, site }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  const { key, permit, site } = parse(await readCapture('permit'))
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req?.method !== 'GET' ||
    req.url !== detailUrl ||
    req.body != null ||
    !q ||
    Object.keys(q).length !== 2 ||
    JSON.stringify(q.id) !== JSON.stringify([key.request_identifier]) ||
    JSON.stringify(q.Panel) !== '["ViewAll"]'
  )
    throw invalidSourceRecord;
  const source = 'source_http_request_permit'
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.permit)
  async function entity(kind, obj) {
    await writeJson(kind, obj)
    await link(kind + '_has_source_http_request', kind, source)
  }
  const target = 'property_improvement'
  await entity(target, permit)
  await entity('normalized_address', site)
  await link('property_improvement_has_address', target, 'normalized_address')
  await entity('parcel', { parcel_identifier: key.facility })
  await link('parcel_has_property_improvement', 'parcel', target)
  await entity('property', {
    parcel_identifier: key.facility,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await link('property_has_property_improvement', 'property', target)
  await entity('file', {
    name: 'Delaware DNREC ' + key.type + ' ' + key.permit_number,
    original_url: detailUrl + '?id=' + key.request_identifier + '&Panel=ViewAll',
  })
  await link('property_improvement_has_file', target, 'file')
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
