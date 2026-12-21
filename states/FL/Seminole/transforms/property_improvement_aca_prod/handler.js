const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/SEMINOLECO/Export2CSV.ashx'
function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
function parse(text) {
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
  if (quoted) throw Error('Truncated OneStop CSV')
  if (field.trim() || row.length) rows.push([...row, field.trim()])
  if (
    rows.shift()?.join('|') !==
    'Date|Record Number|Record Type|Description|Project Name|Address|Status|Short Notes|'
  )
    throw invalidSourceRecord;
  const seen = new Set()
  let day
  return rows.map((fields) => {
    const [stamp, number, type, description, project, address, status] = fields
    const date = stamp.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
    if (
      fields.length !== 9 ||
      !number ||
      !type ||
      !validDate(date) ||
      (day && date !== day) ||
      seen.has(number)
    )
      throw invalidSourceRecord;
    seen.add(number)
    day = date
    return { date, number, type, description, project, address, status }
  })
}
const pattern = /^BP-(?:[A-Z0-9]+-)+\d{2}-\d{8}$/
const statuses = {
  'Inspection Phase': 'InProgress',
  'Pending Certificate Issuance': 'InProgress',
  'CC Issued': 'Completed',
  'CO Issued': 'Completed',
  'Permit Issued': 'Permitted',
}
function eligible(row) {
  return pattern.test(row.number) && / Permit$/i.test(row.type) && Object.hasOwn(statuses, row.status)
}
// The CSV joins street and postal city without punctuation. Require a recognized boundary
// and a printed ZIP. Never supply the city from the issuing jurisdiction.
function site(row) {
  const raw = row.address.toUpperCase().replace(/\s+/g, ' ')
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) (ALY|AVE|BLVD|BND|BR|CIR|CRES|CSWY|CT|CTR|CV|DR|FRK|HOLW|HWY|ISLE|KNL|KNLS|KNOB|LN|LOOP|MEWS|OVAL|PARK|PASS|PATH|PIKE|PKWY|PL|PLZ|PT|RD|RUN|SQ|ST|TER|TRCE|TRL|VLG|VW|WAY|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))? (ALTAMONTE SPRINGS|CASSELBERRY|CHULUOTA|FERN PARK|GENEVA|GOLDENROD|HEATHROW|LAKE MARY|LONGWOOD|MAITLAND|MIDWAY|MIMS|ORLANDO|OSTEEN|OVIEDO|SANFORD|WINTER PARK|WINTER SPRINGS) (3[234]\d{3})(?:-(\d{4}))?$/.exec(
      raw,
    )
  if (
    !m ||
    ![m[3], m[6]].every(
      (v) =>
        !v ||
        !/^(?:X+|0+|NA|TBD|NONE|NULL|UNK|NO ADDRESS|NO NAME|PRIVATE)$|\b(?:CONFIDENTIAL|EXEMPT|VACANT|REDACTED|UNASSIGNED|UNKNOWN|UNNAMED|NOT ASSIGNED|UNIT|APT|STE|SUITE)\b/.test(
          v,
        ),
    ) ||
    !/[A-Z]/.test(m[3]) ||
    (/\b(?:UNIT|APT|SUITE|STE)\s*#?\s*\d+\b/i.test(row.description) && !m[6])
  )
    throw invalidSourceRecord;
  for (const match of row.description.matchAll(/\b(?:UNIT|APT|SUITE|STE)\s*#?\s*(\d+[A-Z]?)\b/gi)) {
    if (match[1].toUpperCase() !== m[6]) throw Error('Conflicting unit in work description')
  }
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    county_name: 'Seminole',
    state_code: 'FL',
    country_code: 'US',
    route_number: null,
  }
}
function improvement(row) {
  const { type, project, description } = row
  let kind
  if (/Mechanical/.test(type)) kind = 'MechanicalHVAC'
  else if (/Electrical/.test(type)) kind = 'Electrical'
  else if (/Plumbing/.test(type))
    kind = /\bgas\b/i.test(project)
      ? 'GasInstallation'
      : /re-?pipe|water heater|plumbing|water line/i.test(project + ' ' + description)
        ? 'Plumbing'
        : null
  else if (/Reroof/.test(type)) kind = 'Roofing'
  else if (/Fence/.test(type)) kind = 'Fencing'
  else if (/Demolition/.test(type)) kind = 'Demolition'
  else if (/Mobile Home/.test(type)) kind = 'MobileHomeRV'
  else if (/Door|Window/i.test(project) || /\bsoffit\b/i.test(description))
    kind = 'ExteriorOpeningsAndFinishes'
  else if (/Pool Enclosure/.test(project)) kind = 'ScreenEnclosure'
  else if (/Addition/.test(type)) kind = 'BuildingAddition'
  else if (/New Residential/.test(type)) kind = 'ResidentialConstruction'
  else kind = 'GeneralBuilding'
  const work = project + ' ' + description
  let action = null
  if (/\breplacement permit\b/i.test(work)) action = null
  else if (/\b(replac(?:e|ing|ement)|re-?pipe|re-?roof|change[ -]?out)\b/i.test(work)) action = 'Replacement'
  else if (/Alteration/.test(type)) action = 'Alteration'
  else if (kind === 'Demolition') action = 'Remove'
  else if (kind === 'BuildingAddition') action = 'Addition'
  else if (/\brepair\b/i.test(work)) action = 'Repair'
  else if (/\bnew\b/i.test(type)) action = 'New'
  const provider = /\bprivate provider\b/i.test(description) && !/\b(?:no|not|without)\b/i.test(description)
  return {
    private_provider_plan_review: provider && /\bplan review\b/i.test(description) ? true : undefined,
    private_provider_inspections: provider && /\binspections?\b/i.test(description) ? true : undefined,
    permit_number: row.number,
    application_received_date: row.date,
    improvement_status: statuses[row.status],
    improvement_type: kind,
    improvement_action: action,
    completion_date: null,
    contractor_type: null,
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
    req.multiValueQueryString.flag?.length !== 1 ||
    !/^\d{2,4}$/.test(req.multiValueQueryString.flag[0])
  )
    throw invalidSourceRecord;
  const row = parse(await readCapture('permit')).find((r) => r.number === input.captures.request_identifier)
  if (!row || !eligible(row)) throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  for (const [name, value] of Object.entries({
    normalized_address: site(row),
    property_improvement: improvement(row),
    file: {
      name: 'Seminole County OneStop building export ' + row.date + ' ' + row.number,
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
