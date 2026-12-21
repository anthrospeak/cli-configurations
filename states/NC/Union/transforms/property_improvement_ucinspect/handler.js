const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{8}[A-Z0-9]{0,4}$/
const missing =
  /\b(?:UNK|UNKNOWN|UNASSIGNED|UNNAMED|VACANT|TBD|NONE|NULL|NA|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|UNAVAILABLE)\b/
const suffixes =
  'Rd St Ave Blvd Cir Dr Pkwy Ln Way Pl Ter Ct Pt Trl Loop Trce Run Path Aly Cv Xing Sq Ext Hts Rdg Bnd Row Grv Mnr Crk Gln Walk Pike Park Hwy'.split(
    ' ',
  )
function street(raw, city = null, zip = null) {
  const line = clean(raw).replace(/\./g, '')
  const match =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (
    !match ||
    missing.test(line) ||
    (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || missing.test(city))) ||
    (zip !== null && !/^(?!00000|99999)\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Missing or invalid physical address')
  const parts = match[2].split(' ')
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.length > 1 && suffixes.find((x) => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|AND|OR|PO BOX)\b/.test(name) ||
    (!suffix && !/^(?:(?:US|NC) )?HWY \d+[A-Z]?$/.test(name)) ||
    (suffix && /\b\d+\b/.test(name) && !/^((?:US|NC) )?HWY \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Union',
    state_code: 'NC',
    street_number: match[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) ?? null,
    plus_four_postal_code: zip?.split('-')[1] ?? null,
  }
}

const base = 'https://ucinspect.unioncountync.gov/EvolvePublic/'
function permitCSV(raw, id) {
  // Evolve's "Export to Excel" is a headerless CSV. Require one complete row.
  const cells = []
  let text = String(raw)
    .replace(/^\uFEFF/, '')
    .trimEnd()
  while (text) {
    const m = /^(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|$)/.exec(text)
    if (!m || !m[0]) throw Error('Invalid or multiple CSV records')
    cells.push((m[1] ?? m[2]).replace(/""/g, '"').trim())
    text = text.slice(m[0].length)
  }
  const [location, code, record, contractor, action] = cells
  const status = /^(\d{9}) \((.+?) (\d{1,2})\/(\d{1,2})\/(\d{4})\)$/.exec(record)
  if (
    cells.length !== 5 ||
    action !== 'Permit Details' ||
    !status ||
    status[1] !== id ||
    !/^\d+ - .+/.test(code)
  )
    throw invalidSourceRecord;
  const [, number, state, m, d, y] = status
  const date = [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-')
  if (date <= '1900-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
    throw invalidSourceRecord;
  const parts = clean(location).split(/,\s*/)
  if (parts.length !== 2) throw Error('Missing or ambiguous permit street and city')
  return { number, state, date, code, contractor: clean(contractor), address: street(...parts) }
}

async function mapPreparedRecord({ input, readCapture, writeRelationship, writeJson }) {
  const captures = input.captures.captures
  const capture = captures[0]
  const request = capture?.request
  const id = /^permit-(\d{9})$/.exec(capture?.name)?.[1]
  if (
    captures.length !== 1 ||
    !id ||
    request.method !== 'GET' ||
    !request.url.startsWith(base) ||
    !/^tempview\/exportresults_\d+\.csv$/.test(request.url.slice(base.length))
  )
    throw invalidSourceRecord;
  const p = permitCSV(await readCapture(capture.name), id)
  const types = [
    [/Mechanical/i, 'MechanicalHVAC'],
    [/Electrical/i, 'Electrical'],
    [/Plumbing/i, 'Plumbing'],
    [/Generator Fuel Source|Gas Piping/i, 'GasInstallation'],
    [/Single Family|Multi.?Family/i, 'ResidentialConstruction'],
    [/Mobile Home/i, 'MobileHomeRV'],
    [/Solar/i, 'Solar'],
    [/Pool|Spa\b/i, 'PoolSpaInstallation'],
    [/Roof/i, 'Roofing'],
    [/Demolition/i, 'Demolition'],
    [/Accessory Building|Building Renovation|New Construction/i, 'GeneralBuilding'],
  ]
  const kind = types.find(([test]) => test.test(p.code))?.[1] ?? null
  const status =
    {
      Issued: 'Permitted',
      Completed: 'Completed',
      Cancelled: 'Cancelled',
      'In Progress': 'InProgress',
      'On Hold': 'OnHold',
    }[p.state] ?? null
  const value = {
    permit_number: id,
    improvement_type: kind,
    improvement_status: status,
    completion_date: p.state === 'Completed' ? p.date : null,
    contractor_type: null,
  }
  if (p.state === 'Issued') value.permit_issue_date = p.date
  if (/ - New /i.test(p.code)) value.improvement_action = 'New'
  if (/Renovation/i.test(p.code)) value.improvement_action = 'Alteration'
  const company =
    /\b(?:INC|LLC|LTD|LP|CORP|COMPANY|HEATING|PLUMBING|BUILDERS|MECHANICAL|ELECTRIC(?:AL)?|ENERGY|CONSTRUCTION|SERVICES)\b/.test(
      p.contractor,
    ) && !missing.test(p.contractor)
  if (company && ['MechanicalHVAC', 'Electrical', 'GasInstallation', 'Plumbing'].includes(kind))
    value.contractor_type = 'Specialist'
  let i = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++i })
  async function put(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', p.address)
  await put('property_improvement', value)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await put('file', {
    name: 'Union County permit ' + id,
    document_type: 'BuildingPermit',
    original_url: request.url,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (company) {
    await put('company', { name: p.contractor, sunbiz_document_number: null })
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
