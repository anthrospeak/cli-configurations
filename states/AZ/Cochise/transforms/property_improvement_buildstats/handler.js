// Buildstats public sample table only. Neither a county-wide feed nor an archive.
const url = 'https://buildstats.com/data/arizona/cochise-county'
function iso(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw invalidSourceRecord;
  return value
}
function date(value) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (20\d\d)$/.exec(value)
  if (!m) throw Error('Unexpected permit date')
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(m[1]) + 1
  return iso(m[3] + '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0'))
}
function valid(input) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'issued,parcel,permit_number' ||
    typeof input.permit_number !== 'string' ||
    !/^\d{6,12}$/.test(input.permit_number) ||
    typeof input.parcel !== 'string' ||
    !/^[1-9]\d{7}[A-Z]?$/.test(input.parcel) ||
    !iso(input.issued)
  )
    throw invalidSourceRecord;
}
function permits(html) {
  const matches = [
    ...html.matchAll(/<section\b[^>]*id="sample-records"[^>]*>([\s\S]*?)<\/section>/gi),
  ]
  if (matches.length !== 1 || !html.includes('Cochise County, AZ Building Permit Data'))
    throw invalidSourceRecord;
  const table = matches[0][1]
  const cell = (s) =>
    s
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
  const headings = Array.from(table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi), (m) => cell(m[1]))
  if (
    headings.join('|') !==
    'Permit #|Type|Status|Applied|Issued|Address|Parcel ID|Job value|Contractor'
  )
    throw invalidSourceRecord;
  const entries = Array.from(table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), (r) =>
    Array.from(r[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (m) => cell(m[1])),
  ).slice(1)
  if (
    !entries.length ||
    entries.length !== Number(/(\d+) real records from the file/.exec(cell(table))?.[1])
  )
    throw Error('Incomplete permit sample')
  const seen = new Set()
  return entries.map((cells) => {
    const [permit_number, type, status, applied, issued, street, parcel, value, contractor] = cells
    const row = { permit_number, issued: date(issued), parcel }
    valid(row)
    if (cells.length !== 9 || seen.has(permit_number) || date(applied) > row.issued)
      throw invalidSourceRecord;
    seen.add(permit_number)
    return { row, type, status, applied: date(applied), street, value, contractor }
  })
}
function select(html, input) {
  valid(input)
  const hit = permits(html).find((p) => p.row.permit_number === input.permit_number)
  if (!hit || hit.row.issued !== input.issued || hit.row.parcel !== input.parcel)
    throw invalidSourceRecord;
  return hit
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const directions = /^(?:[NS][EW]?|[EW])$/
const suffixes = new Map(
  'Aly Ave Blvd Cir Ct Cv Cyn Dr Hwy Ln Loop Pkwy Pl Rd Rdg Sq St Ter Trl Way Walk Xing Pass Path Pt Row'
    .split(' ')
    .map((s) => [s.toUpperCase(), s]),
)
function address(raw, city = null, zip = null, unit = null) {
  let line = clean(raw).replace(/\./g, '')
  if (
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|MULTIPLE|VARIOUS|TBD|NONE|NULL|VACANT|UNADDRESSED|NOT AVAILABLE|NOT PROVIDED|REDACTED|WITHHELD|UNLOCATED|UNK|NA|N A|NO NAME|NO ADDRESS|NO SITUS|N\/A|UNAVAILABLE|NOT ASSIGNED|PO BOX|MISSING)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  const part = /\s+(?:#\s*|(?:APT|STE|UNIT|SUITE|LOT|SPACE|SPC|BLDG)\s+#?)([A-Z\d-]+)$/.exec(line)
  if (part) {
    if (unit && unit !== part[1]) throw invalidSourceRecord;
    unit = part[1]
    line = line.slice(0, part.index)
  }
  if (
    unit &&
    (!/^[A-Z\d]+(?:-[A-Z\d]+)*$/.test(unit) ||
      /^(?:UNKNOWN|UNASSIGNED|NONE|TBD|NULL|0+)$/.test(unit))
  )
    throw invalidSourceRecord;
  const words = line.split(' ')
  const number = words.shift()
  const pre = words.length > 1 && directions.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.get(words.at(-1))
  if (suffix) words.pop()
  const street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:APT|STE|UNIT|SUITE|LOT|SPC|SPACE|BLDG|BOX|OR|AND)\b/.test(street) ||
    words.some((w) => suffixes.has(w)) ||
    (!suffix && /\d$/.test(street))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    county_name: 'Cochise',
    state_code: 'AZ',
    country_code: 'US',
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c, ...extra] = input.captures.captures
  const m = /^permit-(\d+)-(\d{4}-\d\d-\d\d)-(\d{8}[a-z]?)$/.exec(c?.name)
  if (
    !m ||
    extra.length ||
    c.type !== 'html' ||
    c.request?.url !== url ||
    c.request.method !== 'GET' ||
    Object.keys(c.request).length !== 2 ||
    !input.capture_documents?.[c.name]
  )
    throw Error('Unexpected sample capture')
  const p = select(await readCapture(c.name), {
    permit_number: m[1],
    issued: m[2],
    parcel: m[3].toUpperCase(),
  })
  const line = clean(p.street)
  const place = /\s+WILLCOX$/.test(line) ? 'WILLCOX' : null
  const site = address(place ? line.slice(0, -8) : line, place)
  const type = { Residential: 'ResidentialConstruction', Commercial: 'CommercialConstruction' }[
    p.type
  ]
  if (!type || !['CLOSED', 'OPEN', 'ISSUED'].includes(p.status))
    throw Error('Unsupported sample classification')
  // Open or closed does not identify a completion or inspection date.
  const permit = {
    permit_number: p.row.permit_number,
    application_received_date: p.applied,
    permit_issue_date: p.row.issued,
    improvement_type: type,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value) => {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[c.name],
  )
  await emit('property_improvement', permit)
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('parcel', { parcel_identifier: p.row.parcel })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await emit('file', {
    name: 'Buildstats Cochise County public sample, permit ' + p.row.permit_number,
    original_url: url,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (/\b(?:LLC|INC\.?|CORPORATION|PLUMBING|CONSTRUCTION|ELECTRIC)$/i.test(p.contractor)) {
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
