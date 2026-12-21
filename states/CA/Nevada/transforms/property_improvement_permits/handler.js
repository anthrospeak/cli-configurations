const suffixes = {
  ALY: 'Aly',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BL: 'Blvd',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  CI: 'Cir',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  DR: 'Dr',
  DRIVE: 'Dr',
  HWY: 'Hwy',
  HY: 'Hwy',
  HIGHWAY: 'Hwy',
  LN: 'Ln',
  LANE: 'Ln',
  PKWY: 'Pkwy',
  PK: 'Pkwy',
  PL: 'Pl',
  PLACE: 'Pl',
  RD: 'Rd',
  ROAD: 'Rd',
  ST: 'St',
  STREET: 'St',
  TER: 'Ter',
  TERRACE: 'Ter',
  TR: 'Trl',
  TRL: 'Trl',
  TRAIL: 'Trl',
  WAY: 'Way',
  WY: 'Way',
  LOOP: 'Loop',
}
function site(line) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?(?: 1\/2)?) (?:(N|S|W|E|NE|SE|NW|SW) )?([A-Z0-9.' -]+?) (ALY|AV|AVE|AVENUE|BL|BLVD|BOULEVARD|CI|CIR|CIRCLE|CT|COURT|DR|DRIVE|HWY|HY|HIGHWAY|LN|LANE|PKWY|PK|PL|PLACE|RD|ROAD|ST|STREET|TER|TERRACE|TR|TRL|TRAIL|WAY|WY|LOOP)(?: (N|S|W|E|NE|SE|NW|SW))?(?: (?:UNIT |STE |SUITE |APT |SPC |# ?)([A-Z0-9-]+))?(,? )([A-Z][A-Z' -]*?)$/.exec(
      line,
    )
  const bad =
    /^(?:0+|X+|[-]+|N A|NA|NO CITY ASSIGNED)$|\b(?:TBD|NULL|UNKNOWN|UNK|NONE|VACANT|UNNAMED|UNASSIGNED|CONFIDENTIAL|REDACTED|WITHHELD|NO (?:SITE|ADDRESS|SITUS|STREET|CITY|LOCATION)|PENDING|TBA|NOT ASSIGNED|BOX|UNIT|APT|STE|SUITE|SPC|LOT|BLDG|SPACE)\b/
  if (
    !m ||
    /^9{5,}$/.test(m[1]) ||
    !suffixes[m[4]] ||
    !/[A-Z]/.test(m[3]) ||
    [m[3], m[6], m[8]].some((v) => v && bad.test(v)) ||
    m[3].split(' ').some((w) => /^(?:N|S|W|E|NE|SE|NW|SW)$/.test(w)) ||
    /^(?:[A-Z]|[NESW]{2}) /.test(m[8]) ||
    (m[6] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(m[6])) ||
    /^(?:[A-Z]|[A-Z]+ (?:ST|AVE|RD|BLVD|DR|LN))$/.test(m[8])
  )
    throw Error('Missing or ambiguous Nevada site or unit')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffixes[m[4]],
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    city_name: m[8],
    state_code: 'CA',
    county_name: 'Nevada',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}

const origin = 'https://permits.nevadacountyca.gov'
const exportUrl = origin + '/citizenaccess/Export2CSV.ashx'
function iso(date) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
  if (!m) throw Error('Missing record date')
  const value = [m[3], m[1], m[2]].join('-')
  if (new Date(value).toISOString().slice(0, 10) !== value) throw invalidSourceRecord;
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
  if (header?.join('|') !== 'Date|Permit Number|Permit Type|Usage|Description|Address|Status|')
    throw invalidSourceRecord;
  const seen = new Set()
  const records = rows.map((fields) => {
    const [date, number, type, usage, description, address, status] = fields
    if (fields.length !== 8 || fields[7] || !number || !type || seen.has(number))
      throw Error('Incomplete or duplicate Nevada permit row')
    seen.add(number)
    return { date: iso(date), number, type, usage, description, address, status }
  })
  if (!records.length || records.some((r) => r.date !== records[0].date))
    throw invalidSourceRecord;
  return records
}

const numberPattern = /^[1-9]\d{5}$/
function eligible(r) {
  return (
    numberPattern.test(r.number) &&
    ['Issued', 'Finaled'].includes(r.status) &&
    ['Express Permit', 'Full Review'].includes(r.type) &&
    /^(?:Residential|Commercial) /.test(r.usage)
  )
}
function permitSite(r) {
  const parts = /^([^,]+), ([A-Z][A-Z '-]+) CA(?: (9\d{4})(?:-(\d{4}))?)?$/.exec(
    r.address.trim().toUpperCase().replace(/\s+/g, ' '),
  )
  if (!parts || parts[3] === '99999') throw Error('Missing Nevada permit work location')
  const a = site(parts[1] + ', ' + parts[2])
  if (a.city_name !== parts[2]) throw Error('Ambiguous work location')
  a.postal_code = parts[3] || null
  a.plus_four_postal_code = parts[4] || null
  if (a.postal_code && !/^9[56]\d{3}$/.test(a.postal_code)) throw Error('Invalid work ZIP')
  for (const match of r.description
    .toUpperCase()
    .matchAll(/\b(?:UNIT|SUITE|APT|SPACE|SPC)\s*#?\s*(\d+[A-Z]?)\b(?!-)/g))
    if (match[1] !== a.unit_identifier) throw Error('Unconfirmed work unit')
  return a
}

function improvement(r) {
  const desc = r.usage.replace(/^(?:Residential|Commercial) /, '')
  const types = [
    [/^(?:Platinum Program )?(?:Re-?Roof|Roof)/i, 'Roofing'],
    [/^(?:Misc\. )?Electrical/, 'Electrical'],
    [/^Mechanical/, 'MechanicalHVAC'],
    [/^Plumbing/, 'Plumbing'],
    [/^Solar/, 'Solar'],
    [/^(?:Window|Door)/, 'ExteriorOpeningsAndFinishes'],
    [/^Pool/, 'PoolSpaInstallation'],
    [/^(?:Residential )?Addition/, 'BuildingAddition'],
    [/^Demolition/, 'Demolition'],
  ]
  const kind =
    types.find(([pattern]) => pattern.test(desc))?.[1] ||
    (r.usage.startsWith('Residential ') ? 'ResidentialConstruction' : 'CommercialConstruction')
  const action = /\b(?:change out|replace(?:ment)?|re-?roof)\b/i.test(desc + ' ' + r.description)
    ? 'Replacement'
    : /^(?:Residential )?Addition/.test(desc)
      ? 'Addition'
      : /^Demolition/.test(desc)
        ? 'Remove'
        : /^New /.test(desc)
          ? 'New'
          : null
  // The export labels the date only as Date. Keep the record day on the file.
  return {
    permit_number: r.number,
    improvement_type: kind,
    improvement_action: action,
    improvement_status: r.status === 'Finaled' ? 'Completed' : 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    req = caps[0]?.request,
    q = req?.multiValueQueryString
  if (
    caps.length !== 1 ||
    caps[0].name !== 'permits' ||
    req?.method !== 'GET' ||
    req.body != null ||
    caps[0].path !== 'captures/permits.csv' ||
    caps[0].type !== 'csv' ||
    req.url !== exportUrl ||
    Object.keys(q || {}).join() !== 'flag' ||
    q.flag.length !== 1 ||
    !/^\d{2,4}$/.test(q.flag[0])
  )
    throw invalidSourceRecord;
  const rows = parse(await readCapture('permits'))
  const row = rows.find((r) => r.number === input.captures.request_identifier)
  if (!row || !eligible(row)) throw invalidSourceRecord;
  const data = {
    normalized_address: permitSite(row),
    property_improvement: improvement(row),
    file: {
      name:
        'Nevada building permit export ' +
        row.date +
        ' ' +
        row.number +
        ' ' +
        row.type +
        ' ' +
        row.usage,
      document_type: 'BuildingPermit',
    },
  }
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permits,
  )
  for (const [key, value] of Object.entries(data)) {
    await writeJson(key, value)
    await link(key + '_has_source_http_request', key, 'source_http_request')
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
