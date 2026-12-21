const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/CITRUS/Export2CSV.ashx'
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
  if (quoted) throw Error('Truncated Citrus CSV')
  if (field.trim() || row.length) rows.push([...row, field.trim()])
  if (rows.shift()?.join('|') !== 'Date|Record Number|Record Type|Address|Status|Expiration Date|')
    throw invalidSourceRecord;
  const seen = new Set()
  let day
  return rows.map((fields) => {
    const [stamp, number, type, address, status, expiration] = fields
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
    return { date, number, type, address, status, expiration }
  })
}
const pattern = /^BLD\d{4}-\d{4,}$/
const types = {
  'AC Change Out Residential Express': 'MechanicalHVAC',
  'Accessory Structure': 'GeneralBuilding',
  'Aluminum Structure': 'GeneralBuilding',
  Commercial: 'CommercialConstruction',
  Residential: 'ResidentialConstruction',
  'Roof Standard': 'Roofing',
  'Residential Roof Express': 'Roofing',
  'Residential Plumbing Express': 'Plumbing',
  'Residential Electrical Express': 'Electrical',
  'Residential Door and Window Express': 'ExteriorOpeningsAndFinishes',
  'Door and Window Replacement': 'ExteriorOpeningsAndFinishes',
  'Pool-Spa': 'PoolSpaInstallation',
  Electrical: 'Electrical',
  Plumbing: 'Plumbing',
  Mechanical: 'MechanicalHVAC',
  Demolition: 'Demolition',
  Generator: 'Electrical',
  Solar: 'Solar',
  'Mobile Home': 'MobileHomeRV',
  'Waterfront Structure': 'DockAndShore',
  Tank: 'GeneralBuilding',
}
// Closed applications alone do not establish issuance.
function eligible(row) {
  return pattern.test(row.number) && row.status === 'Permit Issued' && Object.hasOwn(types, row.type)
}
function site(row) {
  const raw = row.address.toUpperCase().replace(/\s+/g, ' ')
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (AVE|BLVD|BND|CIR|CRES|CT|CV|DR|HWY|LN|LOOP|PATH|PKWY|PL|PT|RD|RUN|ST|TER|TRCE|TRL|WAY|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))?, ([A-Z '-]+) FL (34[46]\d\d)(?:-(\d{4}))?$/.exec(
      raw,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/^[A-Z]{2}/.test(m[7]) ||
    /\b(?:X+|0+|NA|TBA|TBD|NONE|NULL|UNK|TEST|PRIVATE|PENDING|NO STREET|NO NAME|NO ADDRESS|NO CITY|NOT AVAILABLE|UNKNOWN|UNAVAILABLE|UNDETERMINED|UNASSIGNED|UNNAMED|NOT ASSIGNED|CONFIDENTIAL|MASKED|EXEMPT|VACANT|REDACTED|WITHHELD|UNIT|APT|STE|SUITE)\b/.test(
      [m[3], m[6], m[7]].join(' '),
    ) ||
    /\b(?:ST|RD|DR|CT|BLVD|AVE|LN|WAY|PL) \d/.test(m[3])
  )
    throw invalidSourceRecord;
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
    county_name: 'Citrus',
    state_code: 'FL',
    country_code: 'US',
    route_number: null,
  }
}
function improvement(row) {
  // The export labels the search day only "Date". It does not establish issue or completion.
  const actions = {
    'Door and Window Replacement': 'Replacement',
    'AC Change Out Residential Express': 'Replacement',
    Demolition: 'Remove',
  }
  return {
    permit_number: row.number,
    improvement_type: types[row.type],
    improvement_status: 'Permitted',
    improvement_action: actions[row.type] || null,
    contractor_type: null,
    completion_date: null,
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
        'Citrus County Accela building export ' +
        row.date +
        ' ' +
        row.number +
        ' ' +
        row.type +
        (row.expiration ? ' expires ' + row.expiration : ''),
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
