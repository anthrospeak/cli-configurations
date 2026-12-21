const unknown =
  /\b(?:UNKNOWN|UNK|UNKN|TBD|TBA|NULL|NONE|NA|N A|UNNAMED|NO NAME|NONAME|NO STREET|NO ADDRESS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNASSIGNED|PENDING|UNAVAILABLE|UNADDRESSED|UNDEFINED|UNDETERMINED|X+|T\.B\.D|N\.A|UNLISTED|NOT APPLICABLE|NOT KNOWN|NOT PROVIDED|UNDEVELOPED|UNASSIGN|UNADD|UNNAMED ROAD|NO SITE|UNLOCATED|ADDRESS|T B D|NOT SET|NOT FOUND|MISSING|TEST|NOT YET|PARCEL|MULTIPLE)\b/
const suffixes =
  'Rd Dr St Ln Cir Trl Ct Way Ave Ter Pl Blvd Pkwy Trce Hwy Pt Rdg Walk Cv Run Xing Mdws Pass Lndg Loop Aly Sq Ext Bnd Path Grv Byp Vw Plz Park Hls Hts Trak Wl Bch Crk Est Gln Is Lk Mnr Mill Brg Grn Vly Mdw Wls Btm Knl'.split(
    ' ',
  )
const expanded = {
  ROAD: 'Rd',
  DRIVE: 'Dr',
  STREET: 'St',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  TRAIL: 'Trl',
  COURT: 'Ct',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  PLACE: 'Pl',
  BOULEVARD: 'Blvd',
  PARKWAY: 'Pkwy',
  HIGHWAY: 'Hwy',
  LANDING: 'Lndg',
  MILL: 'Ml',
}
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(line) {
  const parts = clean(line).toUpperCase().split(' ')
  const street_number = parts.shift()
  let unit_identifier = null
  if (/^(?:STE|SUITE|APT|UNIT|#)$/.test(parts.at(-2))) {
    unit_identifier = parts.pop()
    parts.pop()
    if (
      !/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit_identifier) ||
      /^0+$/.test(unit_identifier) ||
      unknown.test(unit_identifier)
    )
      throw Error('Invalid unit')
  }
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  let type = null
  if (!/^HWY \d+[A-Z]?$/.test(parts.join(' '))) {
    const last = parts.pop()
    type = expanded[last] || suffixes.find((s) => s.toUpperCase() === last)
    if (!type) throw Error('Unresolved street type or unit')
  }
  const street_name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    unknown.test(street_name) ||
    parts.some((s) => direction.test(s)) ||
    /\b(?:LOT|UNIT|BLDG|APT|STE|SUITE|TRLR|PO BOX|P O BOX|AND|OR)\b/.test(street_name)
  )
    throw invalidSourceRecord;
  return {
    street_number,
    street_name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier,
    route_number: /^HWY (\d+[A-Z]?)$/.exec(street_name)?.[1] ?? null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'GA',
    county_name: 'Newton',
    country_code: 'US',
  }
}

const root = 'https://newtondevelopment.ncboc.com/case_status/'
const grid = root + 'data/'
const clean = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const date = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().startsWith(d)
const validNumber = (n) => typeof n === 'string' && /^[A-Z]{2,5}\d\d-\d{6}$/.test(n)
const validCase = (n) => typeof n === 'string' && /^[1-9]\d{0,8}$/.test(n)
const status = { Issued: 'Permitted', Active: 'InProgress', Closed: 'Completed' }
function query(filter) {
  return {
    sEcho: ['1'],
    iDisplayStart: ['0'],
    iDisplayLength: ['-1'],
    user_data: ['section=permits&' + filter],
  }
}
function results(data) {
  if (
    !Array.isArray(data.aaData) ||
    data.iTotalDisplayRecords !== data.aaData.length ||
    data.aaData.some((row) => !Array.isArray(row) || row.length !== 14)
  )
    throw invalidSourceRecord;
  return data.aaData
}
function situs(line) {
  const m =
    /^(.+) (COVINGTON|OXFORD|CONYERS|MANSFIELD|NEWBORN|SOCIAL CIRCLE|PORTERDALE|MONTICELLO|LOGANVILLE|JACKSON|MADISON|MONROE|RUTLEDGE|STARRSVILLE), GA (3\d{4})(?:-(\d{4}))?$/.exec(
      clean(line).toUpperCase(),
    )
  if (!m) throw Error('Missing or unresolved permit location')
  return { ...street(m[1]), city_name: m[2], postal_code: m[3], plus_four_postal_code: m[4] ?? null }
}
function inspectionDate(raw) {
  const d = raw.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
  if (!date(d)) throw invalidSourceRecord;
  return d
}
function detail(raw, load, row) {
  const $ = load(raw)
  function field(name) {
    const cells = $('td.info_label')
      .toArray()
      .filter((el) => clean($(el).text()) === name + ' :')
    if (cells.length !== 1) throw Error('Missing or conflicting ' + name)
    return clean($(cells[0]).next('td').text())
  }
  for (const [i, name] of [
    [1, 'Map & Parcel Number'],
    [4, 'Permit Number'],
    [5, 'Location'],
    [6, 'Description Of Work'],
    [7, 'Date Of Application'],
    [9, 'Issued Date'],
    [10, 'Status'],
  ]) {
    if (field(name) !== clean(row[i])) throw invalidSourceRecord;
  }
  if (
    !validCase(row[13]) ||
    !validNumber(row[4]) ||
    !date(row[7]) ||
    !date(row[9]) ||
    row[9] < row[7] ||
    !Object.hasOwn(status, row[10]) ||
    clean(row[0]) !== clean(row[5]) ||
    !/^[A-Z]?\d{1,5}[A-Z]?-\d{1,5}[A-Z]{0,2}$/i.test(row[1]) ||
    !row[1].split('-').every((s) => /[1-9]/.test(s)) ||
    !/^\d+(?:\.\d{2})?$/.test(row[8])
  )
    throw invalidSourceRecord;
  const address = situs(row[5])
  const work = clean(row[6]).toUpperCase()
  const kinds = [
    [/\b(?:ELECTRIC(?:AL)?|FEEDERS|WIRE WHOLE HOUSE|WIRING)\b/, 'Electrical'],
    [/\b(?:HVAC|AIR CONDITIONING|FURNACE|HEAT PUMP)\b/, 'MechanicalHVAC'],
    [/\bPLUMBING\b/, 'Plumbing'],
    [/\b(?:DEMOLITION|DEMO)\b/, 'Demolition'],
    [/\b(?:POOL|SPA)\b/, 'PoolSpaInstallation'],
    [/\b(?:RE-?ROOF|ROOFING)\b/, 'Roofing'],
    [/\bRETAINING WALL\b/, 'GeneralBuilding'],
  ].filter(([pattern]) => pattern.test(work))
  const kind =
    kinds.length === 1
      ? kinds[0][1]
      : /^RBP/.test(row[4])
        ? 'ResidentialConstruction'
        : /^CBP/.test(row[4])
          ? 'CommercialConstruction'
          : null
  const permit = {
    permit_number: row[4],
    application_received_date: row[7],
    permit_issue_date: row[9],
    fee: Number(row[8]),
    improvement_status: status[row[10]],
    improvement_type: kind,
    completion_date: null,
    contractor_type: null,
  }
  const actions = [
    [/\bNEW CONSTRUCTION\b/, 'New'],
    [/\bREPLAC(?:E|EMENT|ING)\b/, 'Replacement'],
    [/\bREPAIRS?\b/, 'Repair'],
    [/\b(?:REMODEL(?:ING)?|ALTERATION)\b/, 'Alteration'],
    [/\bADDITION\b/, 'Addition'],
    [/\b(?:DEMO|DEMOLITION)\b/, 'Remove'],
  ].filter(([pattern]) => pattern.test(work))
  if (actions.length === 1) permit.improvement_action = actions[0][1]
  const headers = $('#case_grid_dt th')
    .toArray()
    .map((e) => clean($(e).text()))
  if (
    headers.join('|') !==
    'Status|Date Called In|Inspection Date Requested|Result Type|Date Inspection Completed|Inspector Name|Cancel|Details'
  )
    throw invalidSourceRecord;
  const inspections = []
  for (const tr of $('#case_grid_dt tr').toArray()) {
    const cells = $(tr).find('td').toArray()
    if (!cells.length) continue
    const [state, , requested, result, completed, inspector] = cells.map((e) => clean($(e).text()))
    const number = /^window\.open\('\/case_status\/viewcase\/inspections\/(\d+)\/my_account'\)$/.exec(
      $(cells[7]).find('input').attr('onclick'),
    )?.[1]
    if (cells.length !== 8 || !number || inspections.some((x) => x.item.inspection_number === number))
      throw Error('Invalid inspection identifier')
    const item = { permit_number: row[4], inspection_number: number }
    const outcome = {
      Approved: 'Passed',
      Passed: 'Passed',
      Failed: 'Failed',
      Disapproved: 'Failed',
      Rejected: 'Failed',
    }[result]
    if (outcome && state !== 'Completed') throw Error('Conflicting inspection outcome')
    if (outcome) item.inspection_status = outcome
    else if (['Scheduled', 'Pending', 'Cancelled', 'In Progress'].includes(state))
      item.inspection_status = state
    if (requested) item.requested_date = inspectionDate(requested)
    if (completed) item.completed_date = inspectionDate(completed)
    const names = /^([A-Z]+) ([A-Z]+)$/i.exec(inspector)
    const title = (s) => s[0].toUpperCase() + s.slice(1).toLowerCase()
    const person =
      names && !unknown.test(inspector.toUpperCase())
        ? {
            first_name: title(names[1]),
            last_name: title(names[2]),
            middle_name: null,
            prefix_name: null,
            suffix_name: null,
            birth_date: null,
            us_citizenship_status: null,
            veteran_status: null,
          }
        : null
    inspections.push({ item, person })
  }
  return { address, parcel_identifier: row[1], permit, inspections }
}

import * as cheerio from 'cheerio'
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const index = captures.find((c) => c.name === 'permit')
  const page = captures.find((c) => c.name === 'case')
  if (
    captures.length !== 2 ||
    index?.request.url !== grid.slice(0, -1) ||
    !page ||
    captures.some((c) => c.request.method !== 'GET')
  )
    throw invalidSourceRecord;
  const rows = results(JSON.parse(await readCapture('permit')))
  const row = rows[0]
  const q = index.request.multiValueQueryString
  const expected = query('permit_no=' + row?.[4])
  if (
    rows.length !== 1 ||
    Object.keys(q).length !== 4 ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
    page.request.url !== root + 'viewcase/permits/' + row[13] ||
    page.request.multiValueQueryString
  )
    throw invalidSourceRecord;
  const { address, parcel_identifier, permit, inspections } = detail(
    await readCapture('case'),
    cheerio.load,
    row,
  )
  const link = (type, from, to) => writeRelationship({ type, from, to, name: [type, from, to].join('_') })
  const request = (c) => 'source_http_request_' + c.name
  for (const c of captures) {
    await writeJson(request(c), c.request)
    if (input.capture_documents)
      await link('source_http_request_has_source_document', request(c), input.capture_documents[c.name])
  }
  async function entity(type, fields, suffix = '') {
    const name = type + suffix
    await writeJson(name, fields)
    for (const c of type === 'property_improvement' ? captures : [page])
      await link(type + '_has_source_http_request', name, request(c))
    return name
  }
  const key = await entity('property_improvement', permit)
  await link('property_improvement_has_address', key, await entity('normalized_address', address))
  await link('parcel_has_property_improvement', await entity('parcel', { parcel_identifier }), key)
  await link(
    'property_has_property_improvement',
    await entity('property', {
      parcel_identifier,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    }),
    key,
  )
  const file = await entity('file', { name: 'Newton permit ' + row[4], original_url: page.request.url })
  await link('property_improvement_has_file', key, file)
  for (const { item: record, person } of inspections) {
    const item = await entity('inspection', record, '_' + record.inspection_number)
    await link('property_improvement_has_inspection', key, item)
    await link('inspection_has_file', item, file)
    if (person)
      await link(
        'inspection_has_person',
        item,
        await entity('person', person, '_' + record.inspection_number),
      )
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
