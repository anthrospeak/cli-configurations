const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/NASSAU/Export2CSV.ashx'
function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
function parse(text) {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const rows = []
  let row = [],
    field = '',
    quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(field.trim())
      field = ''
      if (c === '\n') {
        rows.push(row)
        row = []
      }
    } else field += c
  }
  if (quoted) throw Error('Truncated Nassau CSV')
  if (field.trim() || row.length) rows.push([...row, field.trim()])
  if (rows.shift()?.join('|') !== 'Date|Record Number|Record Type|Project Name|Address|Status|')
    throw invalidSourceRecord;
  const seen = new Set()
  let day
  return rows.map((fields) => {
    const [stamp, number, type, project, address, status] = fields
    const date = stamp.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
    if (
      fields.length !== 7 ||
      fields[6] !== '' ||
      !number ||
      !type ||
      !validDate(date) ||
      (day && date !== day) ||
      seen.has(number)
    )
      throw invalidSourceRecord;
    seen.add(number)
    day = date
    return { date, number, type, project, address, status }
  })
}

const pattern = /^BD-(?:[A-Z]+-){1,3}\d{2}-\d{5}$/
const types = {
  'Residential New Construction': 'ResidentialConstruction',
  'Commercial New Construction': 'CommercialConstruction',
  'Reroof Permit': 'Roofing',
  'Gas Permit': 'GasInstallation',
  'Solar Permit': 'Solar',
  'Sign Permit': 'GeneralBuilding',
  'Demolition Permit': 'Demolition',
  'Mobile Home Permit': 'MobileHomeRV',
}
for (const sector of ['Residential', 'Commercial']) {
  for (const [name, type] of Object.entries({
    Plumbing: 'Plumbing',
    Pool: 'PoolSpaInstallation',
    Mechanical: 'MechanicalHVAC',
    Electrical: 'Electrical',
    Fire: 'FireProtectionSystem',
    Gas: 'GasInstallation',
    Solar: 'Solar',
    Roofing: 'Roofing',
    Addition: 'BuildingAddition',
    Demolition: 'Demolition',
  }))
    types[sector + ' ' + name + ' Permit'] = type
}
// Legacy imports and applications in review do not establish actual permits.
const statuses = {
  'Closed - Complete': 'Completed',
  'Inspections Pending': 'Permitted',
  'Permit Issued': 'Permitted',
  Issued: 'Permitted',
}
function eligible(row) {
  return (
    pattern.test(row.number) &&
    Object.hasOwn(statuses, row.status) &&
    Object.hasOwn(types, row.type)
  )
}
function site(row) {
  const raw = row.address.toUpperCase().replace(/\s+/g, ' ')
  // Some sites print just a route designation or an unsuffixed street name.
  const route = /^([1-9]\d*) ((?:CR|SR|US) ([1-9]\d*[A-Z]?)), ([A-Z '-]+) FL (320\d\d)$/.exec(raw)
  const bare = /^([1-9]\d*) ([A-Z]{2,} [A-Z]{2,}), ([A-Z '-]+) FL (320\d\d)$/.exec(raw)
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (AVE|BLVD|BND|CIR|CRES|CT|CV|DR|HWY|LN|LOOP|PATH|PKWY|PL|PT|RD|RUN|ST|TER|TRCE|TRL|WAY|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))?, (?:([A-Z '-]+) FL )?(320\d\d)(?:-(\d{4}))?$/.exec(
      raw,
    ) ||
    (route && [raw, route[1], null, route[2], null, null, null, route[4], route[5]]) ||
    (bare && [raw, bare[1], null, bare[2], null, null, null, bare[3], bare[4]])
  if (
    !m ||
    (m[6] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(m[6])) ||
    !/[A-Z]/.test(m[3]) ||
    (m[7] && !/^[A-Z]{2}/.test(m[7])) ||
    /\b(?:X+|0+|NA|TBA|TBD|NONE|NULL|UNK|TEST|PRIVATE|PENDING|NO STREET|NO NAME|NO ADDRESS|NO CITY|NOT AVAILABLE|UNKNOWN|UNAVAILABLE|UNDETERMINED|UNASSIGNED|UNNAMED|NOT ASSIGNED|CONFIDENTIAL|MASKED|EXEMPT|VACANT|REDACTED|WITHHELD|UNIT|APT|STE|SUITE|PO BOX|MULTIPLE|INVALID|MISSING|NOT PROVIDED|UNLISTED|UNDEFINED|NOT APPLICABLE|NOT KNOWN|NO SITUS|NO LOCATION|ADDRESS|NONAME|TO BE ASSIGNED|UNDEVELOPED|UNDISCLOSED|UNIDENTIFIED|NOT LISTED|NOT YET|NO SITE|NO NUMBER|TBA|NO ROAD|NO NAME|STREET NAME|NOT FOUND|ADDRESS PENDING|UNDEFINED|UNSPECIFIED|RESTRICTED)\b/.test(
      [m[3], m[6], m[7]].join(' '),
    ) ||
    /\b(?:ST|RD|DR|CT|BLVD|AVE|LN|WAY|PL) \d|\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(m[3])
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4] ? m[4][0] + m[4].slice(1).toLowerCase() : null,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7] || null,
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    county_name: 'Nassau',
    state_code: 'FL',
    country_code: 'US',
    route_number: route?.[3] || null,
  }
}

function improvement(row) {
  // The label "Date" does not distinguish application, issue or completion dates.
  const action = / New Construction$/.test(row.type)
    ? 'New'
    : row.type.includes('Demolition')
      ? 'Remove'
      : row.type.includes('Addition')
        ? 'Addition'
        : null
  return {
    permit_number: row.number,
    improvement_type: types[row.type],
    improvement_status: statuses[row.status],
    improvement_action: action,
    contractor_type: null,
    completion_date: null,
    private_provider_inspections: /^PRIVATE PROVIDER (INSP|INSPECTIONS) ONLY$/i.test(row.project)
      ? true
      : undefined,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req?.url !== exportUrl ||
    req.method !== 'GET' ||
    Object.keys(req.multiValueQueryString ?? {}).join() !== 'flag' ||
    !Array.isArray(req.multiValueQueryString.flag) ||
    req.multiValueQueryString.flag.length !== 1 ||
    input.captures.sourceUrl !== exportUrl + '?flag=' + req.multiValueQueryString.flag[0] ||
    !/^\d{2,4}$/.test(req.multiValueQueryString.flag[0])
  )
    throw invalidSourceRecord;
  const row = parse(await readCapture('permit')).find(
    (r) => r.number === input.captures.request_identifier,
  )
  if (!row || !eligible(row)) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  for (const [name, value] of Object.entries({
    normalized_address: site(row),
    property_improvement: improvement(row),
    file: {
      name:
        'Nassau County Accela building export ' +
        row.date +
        ' ' +
        row.number +
        ' ' +
        row.type +
        ' ' +
        row.status +
        (row.project ? ' ' + row.project : ''),
      document_type: 'BuildingPermit',
    },
  })) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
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
