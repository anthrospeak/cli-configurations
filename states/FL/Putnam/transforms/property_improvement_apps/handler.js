const url = 'https://apps.putnam-fl.com/bocc/pds/Permits.html'
const clean = (s) =>
  String(s ?? '')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&amp;/g, '&')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
function valid(day) {
  return (
    typeof day === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
function report(html) {
  if (
    !/<title>Putnam County New Permits Listing\s*<\/title>/i.test(html) ||
    !/<\/html>\s*$/i.test(html)
  )
    throw invalidSourceRecord;
  const permits = new Map(),
    dates = new Set()
  const groups = html.matchAll(
    /<h2>New Permits For (\d\d)\/(\d\d)\/(20\d\d) - Posted at 6PM Daily<\/h2>\s*<table class="tab">([\s\S]*?)<\/table>/gi,
  )
  for (const [, mm, dd, yyyy, body] of groups) {
    const day = yyyy + '-' + mm + '-' + dd
    if (!valid(day) || dates.has(day)) throw Error('Invalid or repeated report date')
    dates.add(day)
    const headers = Array.from(body.matchAll(/<th>([^<]+)<\/th>/gi), (m) => clean(m[1]))
    if (
      headers.join('|') !== 'Permit #|Project Location|Permit Type|Description of Work|Contractor'
    )
      throw invalidSourceRecord;
    for (const [, tr] of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      if (tr.includes('<th>')) continue
      const fields = Array.from(tr.matchAll(/<td>([^<]*)<\/td>/gi), (m) => clean(m[1]))
      const [number, location, type, description, contractor] = fields
      if (
        fields.length !== 5 ||
        !/^[1-9]\d{6}$/.test(number) ||
        permits.has(number) ||
        !location ||
        !type
      )
        throw invalidSourceRecord;
      permits.set(number, { number, day, location, type, description, contractor })
    }
  }
  if (
    !dates.size ||
    dates.size !== html.match(/<h2>/gi)?.length ||
    permits.size * 5 !== html.match(/<td\b/gi)?.length ||
    permits.size + dates.size !== html.match(/<tr\b/gi)?.length
  )
    throw Error('Incomplete permit table')
  return { permits, dates }
}
// The county publishes one combined project location. Extract only printed
// localities and explicit unit labels. The listing has no ZIP column.
function site(location) {
  const parts = upper(location).match(
    /^(.+?) (CRESCENT CITY|EAST PALATKA|FLORAHOME|GEORGETOWN|HAWTHORNE|INTERLACHEN|MELROSE|PALATKA|POMONA PARK|SAN MATEO|SATSUMA|WELAKA)$/,
  )
  if (
    !parts ||
    /\b(?:UNKNOWN|UNASSIGNED|NONE|TBD|TEST|ADDRESS|MISSING|VACANT|NULL|UNNAMED|CONFIDENTIAL|EXEMPT|MULTIPLE|REDACTED|NA|PENDING|NO NAME|NO SITE|X+)\b/.test(
      parts[1],
    )
  )
    throw invalidSourceRecord;
  const numberedHighway = /^([1-9]\d*) (N|S|E|W) (HIGHWAY|HWY) (\d+[A-Z]?)$/.exec(parts[1])
  const m = numberedHighway
    ? [
        parts[1],
        numberedHighway[1],
        numberedHighway[2],
        numberedHighway[3],
        null,
        numberedHighway[4],
      ]
    : parts[1].match(
        /^([1-9]\d*[A-Z]?) (?:(N|E|S|W|NW|SW|SE|NE) )?([A-Z0-9 '-]+?) (LN|WAY|ST|RD|CIR|TER|AV|AVE|DR|TRL|CT|PL|BLVD|LOOP|HWY|HIGHWAY)(?: (\d+[A-Z]?))?(?: (?:UNIT |APT |STE |# ?)([A-Z0-9-]+))?$/,
      )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:APT|UNIT|STE|SUITE)\b| (?:ST|RD|CIR|AV|AVE|DR|LN) \d/.test(m[3]) ||
    (m[5] && !numberedHighway && !/^(?:COUNTY|STATE|US|OLD)$/.test(m[3])) ||
    /^(?:0+|-+)$/.test(m[6] || '')
  )
    throw invalidSourceRecord;
  const suffix = numberedHighway
    ? null
    : { AV: 'Ave', HIGHWAY: 'Hwy' }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: null,
    route_number: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: parts[2],
    county_name: 'Putnam',
    state_code: 'FL',
    postal_code: null,
    plus_four_postal_code: null,
    country_code: 'US',
  }
}
function classify({ type, description }) {
  const text = upper(description)
  const types = {
    Electrical: 'Electrical',
    Mechanical: 'MechanicalHVAC',
    Roofing: 'Roofing',
    Plumbing: 'Plumbing',
    'Swimming Pool': 'PoolSpaInstallation',
    Demolition: 'Demolition',
    'Rep. Home': 'ResidentialConstruction',
    Addition: 'BuildingAddition',
    Alteration: 'GeneralBuilding',
    New: 'GeneralBuilding',
  }
  let improvement_type = Object.hasOwn(types, type) ? types[type] : null
  if (['New', 'Rep. Home', 'Alteration', 'Addition'].includes(type)) {
    if (/\b(?:BOAT SLIPS?|BOATHOUSE|DOCK|BULKHEAD)\b/.test(text)) improvement_type = 'DockAndShore'
    else if (/\b(?:MOBILE HOME|M\/H|MANUFACTURED HOME)\b/.test(text))
      improvement_type = 'MobileHomeRV'
    else if (/\b(?:WINDOWS?|DOORS?)\b/.test(text)) improvement_type = 'ExteriorOpeningsAndFinishes'
  }
  const improvement_action =
    { Demolition: 'Remove', New: 'New', Addition: 'Addition', 'Rep. Home': 'Replacement' }[type] ??
    (/\b(?:REPLAC(?:E|ING|EMENT)|CHANGE OUT|RE-ROOF)\b/.test(text)
      ? 'Replacement'
      : type === 'Alteration'
        ? 'Alteration'
        : /^NEW\b/.test(text) && !/\bOVER EXISTING\b/.test(text)
          ? 'New'
          : null)
  return { improvement_type, improvement_action }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const { captures, sourceUrl, request_identifier } = input.captures
  const req = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'report' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    sourceUrl !== url ||
    Object.keys(req).length !== 2
  )
    throw invalidSourceRecord;
  const p = report(await readCapture('report')).permits.get(request_identifier)
  if (!p) throw Error('Permit is not in this listing')
  const address = site(p.location)
  // Storage-unit dimensions describe the work, not a dwelling identifier.
  const unit = upper(p.description)
    .replace(/\bSTORAGE UNIT \d+ SQ\s*FT\b/g, '')
    .match(/\b(?:APT|SUITE|STE|UNIT) #?([A-Z0-9-]*\d[A-Z0-9-]*)\b/)?.[1]
  if (unit && unit !== address.unit_identifier) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (name, value) => {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.report,
  )
  await emit('normalized_address', address)
  await emit('property_improvement', {
    permit_number: p.number,
    ...classify(p),
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  // The report labels a posting day only, without separate issue or application dates.
  await emit('file', {
    name: 'Putnam New Permits ' + p.day + ' ' + p.number + ' ' + p.type + ' ' + p.description,
    original_url: url,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (
    /\b(?:INC|LLC|CORP|CO|LTD|CONSTRUCTION|ROOFING|ELECTRIC|SERVICES|MARINE|PLUMBING|BUILDERS|DEMOLITION|POOLS|ALUMINUM|CONCRETE|CONTRACTOR|AIR|DOZER WORKS)\b/i.test(
      p.contractor,
    ) &&
    !/\b(?:UNKNOWN|NONE|OWNER|WITHHELD|REDACTED|TEST)\b/i.test(p.contractor)
  ) {
    await emit('company', { name: p.contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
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
