const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/coweta/Export2CSV.ashx'
function iso(date) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
  if (!m) throw Error('Missing record date')
  const value = [m[3], m[1], m[2]].join('-')
  if (new Date(value).toISOString().slice(0, 10) !== value)
    throw invalidSourceRecord;
  return value
}
function parse(text) {
  const rows = []
  let quoted = false,
    row = [],
    field = ''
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
  if (quoted) throw Error('Truncated permit export')
  if (field.trim() || row.length) rows.push([...row, field.trim()])
  const header = rows.shift()
  if (
    header?.join('|') !==
    'Date|Record Number|Record Type|Project Name|Address|Status|'
  )
    throw invalidSourceRecord;
  const seen = new Set()
  const records = rows.map((fields) => {
    const [date, number, type, project, address, status] = fields
    if (
      fields.length !== 7 ||
      fields[6] ||
      !number ||
      !type ||
      !status ||
      seen.has(number)
    )
      throw Error('Incomplete or duplicate Coweta permit row')
    seen.add(number)
    return { date: iso(date), number, type, project, address, status }
  })
  if (!records.length || records.some((r) => r.date !== records[0].date))
    throw invalidSourceRecord;
  return records
}
const numberPattern = /^(?:RES|COM)-[A-Z0-9]+-[0-9]{2}-[0-9]+$/
function eligible(row) {
  return (
    numberPattern.test(row.number) &&
    ['Closed - Complete', 'Permit Issued', 'Issued', 'Permit Expired'].includes(
      row.status,
    )
  )
}
function site(value) {
  const line = value.toUpperCase().replace(/\s+/g, ' ').trim()
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) ([A-Z]{2,6})(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |STE |APT |# ?)([A-Z0-9-]+))?, ([A-Z .'-]+),? GA (30\d{3})(?:-(\d{4}))?$/.exec(
      line,
    )
  if (
    !m ||
    /^(99999|999999)$/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    !/[A-Z]/.test(m[7]) ||
    /\b(?:N|E|W|S|NE|NW|SE|SW|UNKNOWN|UNK|UNNAMED|TBD|NONE|NA|NULL|UNASSIGNED|NO ADDRESS|REDACTED|EXEMPT|WITHHELD|PO BOX|P O BOX|VACANT|APT|STE|UNIT)\b/.test(
      [m[3], m[4], m[6], m[7]].join(' '),
    ) ||
    /^(0+|-+)$/.test(m[6])
  )
    throw invalidSourceRecord;
  const full = {
    STREET: 'St',
    ROAD: 'Rd',
    LANE: 'Ln',
    DRIVE: 'Dr',
    COURT: 'Ct',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    TRAIL: 'Trl',
  }
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: full[m[4]] || m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    state_code: 'GA',
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    county_name: 'Coweta',
    country_code: 'US',
    route_number: null,
  }
}
function improvement(row) {
  const type = row.type.replace(/^(?:Residential|Commercial) /, '')
  const types = {
    Deck: 'GeneralBuilding',
    'Accessory Structure': 'GeneralBuilding',
    'Pool Fence': 'Fencing',
    Fence: 'Fencing',
    'Pool/Hot Tub (Residential New)': 'PoolSpaInstallation',
    'Single Family Site Prep': 'SiteDevelopment',
    'Single Family Foundation': 'ResidentialConstruction',
    'New Single Family': 'ResidentialConstruction',
    'New Commercial': 'CommercialConstruction',
    Electrical: 'Electrical',
    Mechanical: 'MechanicalHVAC',
    Plumbing: 'Plumbing',
    Addition: 'BuildingAddition',
    Alteration: 'GeneralBuilding',
    'Alteration Repair': 'GeneralBuilding',
    Demolition: 'Demolition',
    'Manufactured Home': 'MobileHomeRV',
    Gas: 'GasInstallation',
    Solar: 'Solar',
  }
  let kind = types[type] || null
  // The portal combines roofs, siding and windows in one category.
  if (type === 'Re-Roof, Siding and Windows') {
    if (
      /\b(?:windows?|siding)\b/i.test(row.project) &&
      !/\broof/i.test(row.project)
    )
      kind = 'ExteriorOpeningsAndFinishes'
    else if (
      /\b(?:re-?roof|roof)\b/i.test(row.project) &&
      !/\b(?:windows?|siding)\b/i.test(row.project)
    )
      kind = 'Roofing'
  }
  const action = /\breplacement\b/i.test(row.project)
    ? 'Replacement'
    : type === 'Alteration'
      ? 'Alteration'
      : type === 'Addition'
        ? 'Addition'
        : /\bNew\b/.test(type)
          ? 'New'
          : type === 'Demolition'
            ? 'Remove'
            : null
  // The export labels its search date only "Date". Neither issuance nor
  // completion nor receipt is dated independently.
  return {
    permit_number: row.number,
    improvement_type: kind,
    improvement_action: action,
    improvement_status:
      row.status === 'Closed - Complete'
        ? 'Completed'
        : row.status === 'Permit Expired'
          ? null
          : 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures,
    req = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permits' ||
    req?.method !== 'GET' ||
    req.url !== exportUrl ||
    !/^\d{2,4}$/.test(req.multiValueQueryString?.flag?.[0])
  )
    throw invalidSourceRecord;
  const rows = parse(await readCapture('permits'))
  const row = rows.find((r) => r.number === input.captures.request_identifier)
  if (!row || !eligible(row)) throw invalidSourceRecord;
  const address = site(row.address)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = 'source_http_request_permits'
  await writeJson(source, req)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.permits,
  )
  const data = {
    normalized_address: address,
    property_improvement: improvement(row),
    file: {
      name:
        'Coweta County building permit export ' + row.date + ' ' + row.number,
      document_type: 'BuildingPermit',
    },
  }
  for (const [key, value] of Object.entries(data)) {
    await writeJson(key, value)
    await link(key + '_has_source_http_request', key, source)
  }
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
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
