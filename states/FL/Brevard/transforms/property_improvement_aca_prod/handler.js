const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/BREVARD/Export2CSV.ashx'
function iso(date) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
  if (!m) throw Error('Missing application date')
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
  if (
    header?.join('|') !==
    'Application #|Status|Application Type|Date|Address|Expiration Date|Short Notes|'
  )
    throw invalidSourceRecord;
  return rows.map((fields) => {
    const [number, status, type, date, address] = fields
    if (fields.length !== 8 || !number || !type) throw Error('Incomplete BASS row')
    return { number, status, type, date: iso(date), address }
  })
}
function site(value) {
  const parts = value.match(
    /^([1-9]\d*[A-Z]?) (?:(N|S|W|E|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) ([A-Z]{2,5})(?: (N|S|W|E|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |# ?)([A-Z0-9-]+))?, ([A-Z .'-]+) FL (3[234]\d{3})(?:-(\d{4}))?$/,
  )
  if (
    !parts ||
    [parts[3], parts[7], parts[6]].some(
      (s) =>
        s &&
        /^(?:0+|UNKNOWN|TBD|NONE|NA|NULL|UNASSIGNED|NO ADDRESS|REDACTED|VACANT|EXEMPT)$|\b(?:APT|STE|UNIT)\b/.test(
          s,
        ),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: parts[1],
    street_pre_directional_text: parts[2] || null,
    street_name: parts[3],
    street_suffix_type: parts[4][0] + parts[4].slice(1).toLowerCase(),
    street_post_directional_text: parts[5] || null,
    unit_identifier: parts[6] || null,
    city_name: parts[7],
    state_code: 'FL',
    postal_code: parts[8],
    plus_four_postal_code: parts[9] || null,
    route_number: null,
    county_name: 'Brevard',
    country_code: 'US',
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req?.method !== 'GET' ||
    req.url !== exportUrl ||
    !/^\d{2,4}$/.test(req.multiValueQueryString?.flag?.[0])
  )
    throw invalidSourceRecord;
  const rows = parse(await readCapture('permit')).filter(
    (row) => row.number === input.captures.request_identifier,
  )
  if (
    rows.length !== 1 ||
    !/^\d{2}BC\d+$/.test(rows[0].number) ||
    !['Issued', 'Final'].includes(rows[0].status)
  )
    throw invalidSourceRecord;
  const row = rows[0]
  const types = {
    Fence: 'Fencing',
    'Marine Construction': 'DockAndShore',
    Reroof: 'Roofing',
    'Doors-Windows-Shutters': 'ExteriorOpeningsAndFinishes',
    Electrical: 'Electrical',
    Plumbing: 'Plumbing',
    'HVAC-Mechanical': 'MechanicalHVAC',
    'Solar Photovoltaic': 'Solar',
    'SFR Addition': 'BuildingAddition',
    'New Single Family Residence': 'ResidentialConstruction',
    Demolition: 'Demolition',
    Generator: 'Electrical',
    Roof: 'Roofing',
    Gas: 'GasInstallation',
    Pool: 'PoolSpaInstallation',
    'Pool Resurface': 'PoolSpaInstallation',
  }
  const kind = row.type.replace(/^(?:RES|COM) /, '')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to + '_' + type })
  const source = 'source_http_request_permit'
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.permit)
  for (const [name, data] of Object.entries({
    normalized_address: site(row.address),
    property_improvement: {
      permit_number: row.number,
      application_received_date: row.date,
      improvement_type: types[kind] || null,
      improvement_status: row.status === 'Final' ? 'Completed' : 'Permitted',
      completion_date: null,
      contractor_type: null,
    },
    file: {
      name: 'Brevard County building permit export ' + row.number,
      document_type: 'BuildingPermit',
    },
  })) {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, source)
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
