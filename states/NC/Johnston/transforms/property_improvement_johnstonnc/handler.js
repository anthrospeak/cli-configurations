const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
  TRACE: 'Trce',
  ALLEY: 'Aly',
  SQUARE: 'Sq',
  POINT: 'Pt',
  EXTENSION: 'Ext',
  COVE: 'Cv',
}
function address(street, city, state, zip, unit = '') {
  const line = clean(street).replace(/\./g, '')
  const secondary = /^(.+) (?:SUITE |STE |APT |UNIT |#)\s*([A-Z0-9-]+)$/.exec(line)
  if (secondary && clean(unit) && secondary[2] !== clean(unit).replace(/^#/, '')) throw invalidSourceRecord;
  const parts = (secondary ? secondary[1] : line).split(' ')
  const unitId = secondary ? secondary[2] : clean(unit).replace(/^#/, '')
  const placeholder =
    /\b(?:UNK|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNDEFINED|NOT APPLICABLE|NO STREET|UNDETERMINED|NOT PROVIDED|NO NAME)\b/
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    typeof city !== 'string' ||
    !/^[A-Z][A-Z '.-]*$/.test(clean(city)) ||
    placeholder.test(clean(city)) ||
    placeholder.test(line) ||
    !/^[A-Z0-9 '-]+$/.test(parts.join(' ')) ||
    !/[A-Z]/.test(parts.join(' ')) || / (?:AND|OR) |\b(?:PO BOX|P O BOX)\b/.test(line) ||
    (unitId && (!/^[A-Z0-9-]+$/.test(unitId) || placeholder.test(unitId))) ||

    !/^[A-Z]{2}$/.test(state) ||

    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw invalidSourceRecord;

  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unitId || null,
    city_name: clean(city),
    state_code: state,
    postal_code: null,
    plus_four_postal_code: null,
  }
}

const endpoint = 'https://www.johnstonnc.gov/insp/'
const cleanCell = value => value.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi,' ')
  .replace(/&amp;/gi,'&').replace(/&#39;|&apos;/gi,"'").replace(/\s+/g,' ').trim()
function tables(html) {
  if (!/Johnston County, North Carolina/i.test(html)) throw invalidSourceRecord;
  const permits = []
  for (const table of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const lines = [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row =>
      [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(col => cleanCell(col[1])))
    if (lines.length === 1 && !table[1].includes('Application (Permit) Number')) continue
    if (lines.length !== 6) throw Error('Unexpected permit table')
    const row = {}
    for (let i = 0; i < 6; i += 2) {
      if (lines[i].length !== lines[i+1].length) throw Error('Unaligned permit fields')
      lines[i].forEach((name, j) => { row[name] = lines[i+1][j] })
    }
    const id = row['Application (Permit) Number']
    if (!/^\d{4,9}$/.test(id) || !row.Date) throw invalidSourceRecord;
    permits.push({ id, date: row.Date, site: row['Property Address'], type: row['Type of Construction'],
      contractor: row.Contractor, area: row['Square Feet'], cost: row['Construction Cost'] })
  }
  return permits
}
function read(html, number, issued) {
  const rows = tables(html)
  if (!rows.length) throw invalidSourceRecord;
  const row = rows[0]
  const date = new Date(row.date + ' UTC')
  if (!/^[A-Za-z]+ \d{1,2}, \d{4}$/.test(row.date) || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0,10) !== issued || row.id !== number ||
      rows.some(r => JSON.stringify(r) !== JSON.stringify(row)))
    throw invalidSourceRecord;
  const location = /^([^,]+),\s*([^,]+)$/.exec(row.site)
  if (!location || !row.type) throw invalidSourceRecord;
  const site = address(location[1], location[2], 'NC', null)
  return { row, site: { ...site, county_name: 'Johnston' } }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1) throw invalidSourceRecord;
  const { name, request } = captures[0]
  const date = /^permit-(\d{4}-\d{2}-\d{2})$/.exec(name)?.[1]
  const id = input.captures.request_identifier
  if (!date || request.url !== endpoint + 'permit_by_apno.cfm' || request.method !== 'POST' ||
      !/^\d{4,9}$/.test(id) || request.body !== 'PermitNum=' + id)
    throw invalidSourceRecord;
  const { row, site } = read(await readCapture(name), id, date)
  const type = clean(row.type)
  const kinds = [
    [/MECHANICAL|HVAC|AIR CONDITION/, 'MechanicalHVAC'],
    [/ELECTRIC/, 'Electrical'], [/PLUMBING|WATER\/SEWER/, 'Plumbing'],
    [/DEMOLITION/, 'Demolition'], [/ROOF/, 'Roofing'], [/POOL/, 'PoolSpaInstallation'],
    [/MOBILE HOME|MANUFACTURED HOME/, 'MobileHomeRV'], [/ADDITION/, 'BuildingAddition'],
    [/RESIDENTIAL/, 'ResidentialConstruction'], [/COMMERCIAL/, 'CommercialConstruction'],
    [/GARAGE|STORAGE|DECK|PORCH|SHED|BUILDING/, 'GeneralBuilding'],
  ]
  const kind = kinds.find(([pattern]) => pattern.test(type))?.[1]
  if (!kind) throw Error('Unrecognized construction type')
  const actions = [[/CHANGEOUT|REPLACEMENT/, 'Replacement'], [/REPAIR/, 'Repair'],
    [/ALTERATION|REMODEL/, 'Alteration'], [/ADDITION/, 'Addition'], [/DEMOLITION/, 'Remove'], [/\bNEW\b/, 'New']]
  const contractor = clean(row.contractor)
  const company = /\b(LLC|INC|BUILDERS|CONSTRUCTION|AIR CONDITIONING|PLUMBING|ELECTRIC|HEATING|SERVICES)\b/.test(contractor)
    && !/^(SELF|OWNER|UNKNOWN|UNLICENSE)/.test(contractor)
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', site)
  await put('property_improvement', {
    permit_number: row.id, permit_issue_date: date,
    improvement_type: kind, improvement_action: actions.find(([re]) => re.test(type))?.[1] || null,
    improvement_status: 'Permitted', completion_date: null,
    contractor_type: company && /AIR CONDITIONING|PLUMBING|ELECTRIC|HEATING/.test(contractor) ? 'Specialist' : null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await put('file', { name: 'Johnston County permit ' + row.id, document_type: 'BuildingPermit', original_url: request.url })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (company) {
    await put('company', { name: contractor, sunbiz_document_number: null })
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
